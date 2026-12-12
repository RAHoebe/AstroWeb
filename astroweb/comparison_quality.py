"""Filter registered colour comparisons and serve only verified local rasters."""
from concurrent.futures import ThreadPoolExecutor
import logging
import threading
import time

import cv2
import numpy as np
from scipy.spatial import cKDTree

from .comparison import comparison_image
from .comparison_sources import candidates, compare, digest, field_for

MAX_CHOICES = 4
CHECK_VERSION = "quality-v2"


def peaks(image, mask):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).astype(np.float32)
    detail = cv2.GaussianBlur(gray, (0, 0), 1.2) - cv2.GaussianBlur(gray, (0, 0), 5)
    maxima = cv2.dilate(detail, np.ones((13, 13), np.uint8))
    y, x = np.nonzero((detail == maxima) & (detail > 8) & mask)
    strongest = np.argsort(detail[y, x])[-800:]
    return np.column_stack((x[strongest], y[strongest])).astype(float)


def matched_stars(own, comparison, mask):
    """Check the predicted registration, without fitting a new arbitrary transformation."""
    original = peaks(own, mask)
    reference = peaks(comparison, mask)
    if min(len(original), len(reference)) < 24:
        return 0
    tree = cKDTree(reference)
    distance, index = tree.query(original)
    reverse = cKDTree(original).query(reference)[1]
    keep = (distance <= 4) & (reverse[index] == np.arange(len(original)))
    matched = original[keep]
    if len(matched) < 24:
        return 0
    offsets = reference[index[keep]] - matched
    shift = np.median(offsets, axis=0)
    if np.linalg.norm(shift) > 2.5:
        return 0
    consistent = matched[np.linalg.norm(offsets - shift, axis=1) <= 2.25]
    # Dense star fields can produce coincidental pairs. Measure that background
    # at four nearby, deliberately wrong positions using the same tolerance.
    control = [np.count_nonzero(tree.query(original + delta)[0] <= 2.25)
               for delta in [(19,-27), (27,19), (-19,27), (-27,-19)]]
    if len(consistent) < max(24, 5*np.mean(control)):
        return 0
    h, w = mask.shape
    quadrant = (consistent[:, 0] >= w/2).astype(int) + 2*(consistent[:, 1] >= h/2)
    if np.bincount(quadrant, minlength=4).min() < 3:
        return 0
    hull = cv2.convexHull(consistent.astype(np.float32))
    if cv2.contourArea(hull) < .50 * mask.size:
        return 0
    return len(consistent)


def assess(own, image, *, sky_subtracted=False):
    """Require a sharp, colourful image over essentially the entire capture."""
    if image is None or own is None or image.ndim != 3 or image.shape[2] not in (3, 4):
        return 0
    h, w = image.shape[:2]
    if max(h, w) < 1200 or min(h, w) < 480:
        return 0
    bgr = image[:, :, :3]
    valid = image[:, :, 3] > 200 if image.shape[2] == 4 else np.ones((h, w), bool)
    # Opaque black gaps can also occur in surveys without an alpha channel.
    valid &= cv2.dilate(bgr.max(axis=2), np.ones((17,17), np.uint8)) > 1
    if valid.mean() < .95 or valid[h//3:2*h//3, w//3:2*w//3].mean() < .99:
        return 0
    mask = cv2.erode(valid.astype(np.uint8), np.ones((15,15),np.uint8)).astype(bool)
    # Check colour and structure after averaging fine noise and isolated stars.
    small = cv2.resize(bgr, (160,160), interpolation=cv2.INTER_AREA)
    use = cv2.resize(mask.astype(np.uint8), (160,160), interpolation=cv2.INTER_AREA).astype(bool)
    if use.mean() < .90:
        return 0
    pixels = small[use].astype(np.float32)
    light = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)[use]
    dark, bright = np.percentile(light, [10,98])
    if bright-dark < 45 or light.std() < 13:
        return 0
    chroma = np.ptp(pixels, axis=1)
    if np.percentile(chroma,95) < 17 or (pixels[:,0]-pixels[:,2]).std() < 8:
        return 0
    # Sky-subtracted Pan-STARRS frames often contain only stars or the
    # negative imprint of the target. Require a prominent colour structure.
    if sky_subtracted and np.percentile(chroma, 99) < 60:
        return 0
    # A large output canvas alone says nothing about native resolving power.
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    detail = cv2.absdiff(gray, cv2.GaussianBlur(gray,(0,0),1.6))
    if np.mean(detail[mask] > 8) < .015:
        return 0
    original = cv2.resize(own, (w,h), interpolation=cv2.INTER_AREA)
    return matched_stars(original, bgr, mask)


def signature(record, field):
    return digest([CHECK_VERSION, record["id"], record["sha256"]["final"], field,
                   (record.get("gaia") or {}).get("wcs_header"), record.get("fits"),
                   record.get("colour_plates"), record.get("skymap"), record.get("mission_search")])


class Selection:
    """One bounded background scan per capture. Publish each usable local file immediately."""

    def __init__(self, store):
        self.store = store
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="astro-compare")
        self.lock = threading.Lock()
        self.pending = set()

    def shutdown(self):
        self.pool.shutdown(wait=True, cancel_futures=True)

    def saved(self, key):
        data = self.store.get("settings", key, {})
        items = []
        for item in data.get("items", []):
            path = self.store.path(item["file"])
            try:
                stat = path.stat()
            except OSError:
                continue
            if stat.st_size == item["size"] and stat.st_mtime_ns == item["modified"]:
                items.append(item)
        return items, data.get("until", 0) if len(items) == len(data.get("items", [])) else 0

    def choices(self, record):
        field = field_for(self.store, record)
        key = "checked-comparisons:" + signature(record, field)
        with self.lock:
            items, until = self.saved(key)
            if until < time.time() and key not in self.pending:
                self.pending.add(key)
                self.pool.submit(self.scan, key, record, field, list(items))
            checking = key in self.pending
        public = [{k:v for k,v in item.items() if k not in ("file","size","modified")} for item in items]
        return dict(items=public, checking=checking)

    def lookup(self, record, choice):
        key = "checked-comparisons:" + signature(record, field_for(self.store,record))
        items, _ = self.saved(key)
        return next((item for item in items if item["id"] == choice), None)

    def scan(self, key, record, field, items):
        failed = False
        try:
            own = cv2.imread(str(self.store.path(record["poster"])))
            if own is None:
                raise ValueError("Missing poster")
            for candidate in candidates(self.store, record, field):
                if len(items) >= MAX_CHOICES:
                    break
                if any(old["id"] == candidate["id"] for old in items):
                    continue
                try:
                    if candidate["id"] == "allwise":
                        path, scale = comparison_image(self.store,record)
                        coverage, bounds = 1., [0.,0.,1.,1.]
                    else:
                        path, scale, coverage, bounds = compare(self.store,record,candidate["id"])
                    if coverage < .95:
                        continue
                    image = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
                    matches = assess(own, image, sky_subtracted="PanSTARRS" in candidate.get("hips", ""))
                    del image
                    if not matches:
                        continue
                    stat = path.stat()
                    items.append(dict(candidate, matches=matches, scale=scale, coverage=coverage,
                                      bounds=bounds, file=path.relative_to(self.store.root).as_posix(),
                                      size=stat.st_size, modified=stat.st_mtime_ns))
                    self.store.put("settings", key, {"items":items})
                except (OSError, ValueError, cv2.error, np.linalg.LinAlgError):
                    failed = True
                    logging.info("Skipped unavailable comparison %s for %s", candidate["id"],record["id"])
        except Exception:
            failed = True
            logging.exception("Comparison selection failed for %s", record["id"])
        finally:
            with self.lock:
                try:
                    retry = 3600 if failed else 7*86400
                    self.store.put("settings",key,dict(items=items,until=time.time()+retry))
                finally:
                    self.pending.discard(key)

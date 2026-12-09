"""Capture-specific geometry and offline ephemerides for the globe explorer."""
from datetime import datetime, time, timedelta, timezone
from functools import lru_cache
import hashlib
from pathlib import Path
from threading import Lock
from urllib.parse import quote
from uuid import uuid4

import astropy.units as u
import cv2
import erfa
import numpy as np
import requests
from astropy.coordinates import AltAz, ITRS, SkyCoord, get_body
from astropy.coordinates.builtin_frames.utils import get_polar_motion
from astropy.time import Time
from flask import abort, jsonify, send_file, session

from .journey import geometry
from .planner import site
from .survey import sample_survey, survey_for

PLANETS = (
    ("sun", "#ffd47d", 11), ("moon", "#e7ebf7", 9),
    ("mercury", "#cab8a1", 4), ("venus", "#ffe4a3", 5),
    ("mars", "#ee9277", 5), ("jupiter", "#edc2a0", 7),
    ("saturn", "#f0d7a8", 6), ("uranus", "#a9e3e1", 4), ("neptune", "#a9bbff", 4),
)
UV = np.array([[0., 0.], [1., 0.], [1., 1.], [0., 1.]])
LEVELS = (-.8333, -6., -12., -18.)
TILE_LOCKS = tuple(Lock() for _ in range(8))


def observation_time(record):
    obs = record.get("observation") or {}
    if obs.get("date_only") or not obs.get("date_obs"):
        return None
    try:
        date = datetime.fromisoformat(obs["date_obs"])
        if date.tzinfo and 1950 <= date.year <= 2100:
            return date
    except (ValueError, TypeError):
        pass
    return None


def available(record, field):
    return (not record.get("body") and not record.get("capture_kind")
            and field.get("kind") in {"gaia", "wcs"} and bool(field.get("corners"))
            and observation_time(record) is not None)


def footprint(field):
    """Use the native display order from the Gaia or verified FITS alignment."""
    sky = SkyCoord(*np.asarray(field["corners"]).T, unit="deg")
    corners = sky.cartesian.xyz.value.T
    normal = corners.mean(axis=0)
    normal /= np.linalg.norm(normal)
    axis = np.array([0., 0., 1.]) if abs(normal[2]) < .99 else np.array([0., 1., 0.])
    right = np.cross(normal, axis)
    right /= np.linalg.norm(right)
    down = np.cross(normal, right)
    basis = np.array([right, down, normal])
    tangent = corners @ basis.T
    capture = cv2.getPerspectiveTransform(
        (tangent[:, :2]/tangent[:, 2:]).astype(np.float32), UV.astype(np.float32)
    ) @ basis
    centre = np.linalg.solve(capture, [.5, .5, 1.])
    centre /= np.linalg.norm(centre)
    if centre @ normal < 0:
        centre = -centre
    radius = np.max(np.abs(tangent[:, :2]/tangent[:, 2:]))
    near = min(.38, max(np.tan(np.deg2rad(1.7)), radius * 1.70))
    wide = min(.50, max(near * 1.90, radius * 3.30))
    return corners, capture, centre, basis, float(wide), float(near)


def plate_projection(basis, extent):
    right, down, normal = basis
    return np.array([.5 / extent * right + .5 * normal, .5 / extent * down + .5 * normal, normal])


def crossing(samples, altitudes, level, morning):
    if morning:
        indices = np.flatnonzero((altitudes[:-1] <= level) & (altitudes[1:] > level))
        if not len(indices):
            return float(samples[-1])
        index = indices[-1]
    else:
        indices = np.flatnonzero((altitudes[:-1] > level) & (altitudes[1:] <= level))
        if not len(indices):
            return float(samples[0])
        index = indices[0]
    fraction = (level - altitudes[index])/(altitudes[index+1]-altitudes[index])
    return float(samples[index] + fraction*(samples[index+1]-samples[index]))


@lru_cache(maxsize=32)
def observing_night(stamp, lon, lat, elevation, zone, target):
    """Evening-to-morning clock, Earth orientation, and apparent topocentric bodies."""
    from astropy.coordinates import EarthLocation
    from zoneinfo import ZoneInfo
    tz = ZoneInfo(zone)
    evening = (stamp.astimezone(tz)-timedelta(hours=12)).date()
    noon = datetime.combine(evening, time(12), tz)
    ending = datetime.combine(evening+timedelta(days=1), time(12), tz)
    utc = stamp.astimezone(timezone.utc)
    first = int(np.floor((noon.astimezone(timezone.utc)-utc).total_seconds()/600))*10
    last = int(np.ceil((ending.astimezone(timezone.utc)-utc).total_seconds()/600))*10
    steps = np.arange(min(first, 0), max(last, 0)+1, 10)
    times = Time(utc) + steps*u.min
    radians_lon, radians_lat = np.radians([lon, lat])
    up = np.array([np.cos(radians_lat)*np.cos(radians_lon),
                   np.cos(radians_lat)*np.sin(radians_lon), np.sin(radians_lat)])
    east = np.array([-np.sin(radians_lon), np.cos(radians_lon), 0.])
    north = np.cross(up, east)
    location = EarthLocation.from_geodetic(lon*u.deg, lat*u.deg, elevation*u.m)
    frame = AltAz(obstime=times, location=location, pressure=0*u.hPa)
    polar = get_polar_motion(times)
    matrices = erfa.c2t06a(times.tt.jd1, times.tt.jd2, times.ut1.jd1, times.ut1.jd2, *polar)
    bodies, heights = [], {}
    for name, color, radius in PLANETS:
        topo = get_body(name, times, location).transform_to(frame)
        heights[name] = topo.alt.deg
        orbit = get_body(name, times).transform_to(ITRS(obstime=times)).cartesian.xyz.value.T
        orbit /= np.linalg.norm(orbit, axis=1)[:, None]
        azimuth, altitude = topo.az.rad, topo.alt.rad
        horizontal = np.cos(azimuth)[:, None]*north + np.sin(azimuth)[:, None]*east
        local = np.sin(altitude)[:, None]*up + np.cos(altitude)[:, None]*horizontal
        bodies.append(dict(id=name, color=color, radius=radius,
                           position=np.round(np.stack((orbit, local), axis=1), 8).tolist()))
    solar = heights["sun"]
    dark = solar < LEVELS[0]
    start, end = [crossing(steps, solar, LEVELS[0], morning) for morning in (False, True)]
    polar = not np.any(dark) or np.all(dark)
    if start >= end or polar:
        start, end = float(steps[0]), float(steps[-1])
    twilight = [[crossing(steps, solar, angle, False), crossing(steps, solar, angle, True)]
                for angle in LEVELS[1:]]
    if polar or min(solar) >= LEVELS[-1]:
        # Preserve a monotonic tint strip for nights without every twilight stage.
        middle = float(steps[np.argmin(solar)])
        twilight = [[min(middle,a),max(middle,b)]
                    if min(solar)<angle else [middle,middle]
                    for angle,(a,b) in zip(LEVELS[1:],twilight)]
    track = matrices @ np.array(target)
    altitude = np.degrees(np.arcsin(np.clip(track @ up, -1., 1.)))
    selection = (steps >= start) & (steps <= end)
    if not selection.any():
        selection[:] = True
    aim = track[selection].mean(axis=0)
    aim /= np.linalg.norm(aim)
    camera = [float(np.arctan2(aim @ east, aim @ north)), float(np.arcsin(np.clip(aim @ up,-1,1)))]
    peak = np.flatnonzero(selection)[np.argmax(altitude[selection])]
    samples = np.c_[steps, altitude, heights["moon"], solar]
    night = dict(start=start, end=end, minimum=min(start,0.), maximum=max(end,0.),
                 twilight=twilight, polar=bool(polar), samples=np.round(samples,3).tolist(),
                 camera=camera, peak=[int(steps[peak]), round(float(altitude[peak]),1)])
    return dict(firstMinute=int(steps[0]), step=10, matrices=np.round(matrices,8).tolist()), bodies, night


def make_detail(store, basis, extent, survey):
    spec = np.r_[basis.ravel(), extent]
    token = hashlib.sha256(np.round(spec, 10).astype("<f8").tobytes()).hexdigest()[:26]
    path = store.path(f"survey-cache/explorer/{survey}-{token}.webp")
    with TILE_LOCKS[int(token[:2], 16) % len(TILE_LOCKS)]:
        if path.is_file():
            return path
        size = 1400
        axis = ((np.arange(size)+.5)/size*2-1)*extent
        right, down, normal = basis
        rays = normal + axis[None, :, None]*right + axis[:, None, None]*down
        sky = SkyCoord(x=rays[:, :, 0].ravel(), y=rays[:, :, 1].ravel(), z=rays[:, :, 2].ravel(),
                       representation_type="cartesian")
        sky.representation_type = "spherical"
        fov = 2*np.rad2deg(np.arctan(extent))
        order = int(np.clip(round(np.log2(58.6*size/(fov*512))), 1, 9))
        image = sample_survey(store, sky, order, survey).reshape(size, size, 3)
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(uuid4().hex+".webp")
        try:
            if not cv2.imwrite(str(temporary), image, [cv2.IMWRITE_WEBP_QUALITY, 90]):
                raise OSError("Could not save explorer detail")
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)
    return path


def register(app, store, get_object):
    def capture(identifier):
        record = get_object(identifier)
        field = geometry(store, record)
        if not available(record, field):
            abort(404)
        return record, field

    @app.get("/api/objects/<identifier>/explorer")
    def explorer_data(identifier):
        record, field = capture(identifier)
        corners, capture_matrix, centre, basis, wide, near = footprint(field)
        raw = record.get("observation") or {}
        location, zone, assumed = site(record, bool(session.get("admin")))
        lon, lat, elevation = location.lon.deg, location.lat.deg, location.height.to_value(u.m)
        date = observation_time(record)
        orientation, bodies, night = observing_night(date, float(lon), float(lat), float(elevation), zone.key, tuple(centre))
        survey = survey_for(field)
        prefix = f"/media/{quote(record['id'], safe='')}"
        archive = plate_projection(basis, wide)
        archive_corners = np.linalg.solve(archive, np.column_stack((UV, np.ones(4))).T).T
        archive_corners /= np.linalg.norm(archive_corners, axis=1, keepdims=True)
        metadata = record["metadata"]
        return jsonify(id=record["id"], stamp=date.isoformat(), timezone=zone.key,
                       location=[float(lon),float(lat)], assumed=assumed, telescope=raw.get("telescope"),
                       name=metadata.get("name"), targetName=metadata.get("target") or record.get("catalog_id", record["id"]),
                       constellation=metadata.get("constellation"), target=centre.tolist(), corners=corners.tolist(),
                       photo=prefix+"/poster", **orientation, ephemeris=bodies, night=night, survey=survey,
                       geometry=dict(captureMatrix=capture_matrix.tolist(), centre=centre.tolist(),
                                     archiveMatrix=archive.tolist(), archiveCorners=archive_corners.tolist(),
                                     nearMatrix=plate_projection(basis, near).tolist(),
                                     archiveField=float(2*np.rad2deg(np.arctan(wide))),
                                     nearField=float(2*np.rad2deg(np.arctan(near))),
                                     archive=prefix+"/explorer/wide", near=prefix+"/explorer/near"))

    @app.get("/media/<identifier>/explorer/<scale>")
    def explorer_detail(identifier, scale):
        record, field = capture(identifier)
        if scale not in {"wide", "near"}:
            abort(404)
        _, _, _, basis, wide, near = footprint(field)
        try:
            path = make_detail(store, basis, wide if scale=="wide" else near, survey_for(field))
        except (OSError, requests.RequestException, ValueError):
            return jsonify(error="explorer_detail_unavailable"), 503
        return send_file(path, conditional=True, max_age=3600 if record["published"] else 0)

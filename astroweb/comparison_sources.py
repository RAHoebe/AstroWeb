"""Discover photographic fields intersecting a capture and reproject them for the viewer."""
import hashlib
import io
import json
import math
import os
import threading
import uuid
from urllib.parse import urlencode

import cv2
import numpy as np
import requests
from astropy.coordinates import SkyCoord
from PIL import Image

from . import external_http, hubble, skymap
from .comparison import raster_sky
from .journey import geometry

REGISTRY = "https://alasky.cds.unistra.fr/MocServer/query"
CUTOUTS = ("https://alasky.cds.unistra.fr", "https://alaskybis.cds.unistra.fr")
PICKS = {
    "CDS/P/DSS2/color": "DSS2 · STScI",
    "CDS/P/PanSTARRS/DR1/color-z-zg-g": "Pan-STARRS1 · z / g",
    "CDS/P/unWISE/color-W2-W1W2-W1": "unWISE · 3.4 / 4.6 μm",
}
DEFAULT = dict(id="allwise", group="featured", title="AllWISE · 3.4 / 4.6 / 22 μm",
               source="https://irsa.ipac.caltech.edu/data/hips/CDS/AllWISE/RGB-W4-W2-W1/")
LOCKS = tuple(threading.Lock() for _ in range(12))
WORKERS = threading.BoundedSemaphore(2)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()[:32]


def field_for(store, record):
    field = geometry(store, record)
    if record.get("body") or record.get("capture_kind") or not field.get("corners"):
        raise ValueError("comparison_missing")
    return field


def surveys(field):
    # A DSS2 scan defect crosses IC 1396.
    from .survey import survey_for
    for name,title in PICKS.items():
        if name == "CDS/P/DSS2/color" and survey_for(field) == "PanSTARRS":
            continue
        if "PanSTARRS" in name and min(dec for _, dec in field["corners"]) < -30:
            continue
        yield dict(id="hips-"+digest(name), hips=name, title=title, group="featured",
                   source=REGISTRY+"?"+urlencode({"ID":name,"get":"record","fmt":"html"}))


def archive_fields(store,record):
    try:
        return hubble.fields(store,record,local_only=True)
    except (ValueError, OSError, requests.RequestException):
        return []


def colour_archives(store, record):
    for entry in archive_fields(store,record):
        name=entry["id"]
        if (entry.get("provider") in {"noirlab", "colour-plate", "panstarrs"}
                or name.startswith("skymap-") or name in {"heic0510a", "heic0512d"}):
            yield entry


def candidates(store,record,field):
    yield from surveys(field)
    yield DEFAULT
    for entry in colour_archives(store,record):
        name=entry["id"]
        title = entry.get("names") or entry.get("name") or entry.get("title")
        if not title:
            title = " · ".join(filter(None,[entry.get("target"),entry.get("filter")])) or name
        source = entry.get("source") or ("https://hla.stsci.edu/hlaview.html#Images|"+name
                                        if entry.get("filter") else "https://esahubble.org/images/heic2501a/")
        yield dict(id="archive-"+digest(entry), group="archive", title=title, name=name,
                            source=source, credit=hubble.tv_credit(entry), telescope=entry.get("telescope"))


def survey_grid(store,record,field,w,h):
    """Sample the capture WCS, including parity and distortion, on a fine mesh."""
    y,x = np.mgrid[0:h-1:129j,0:w-1:129j]
    sky = raster_sky(store,record,field,(x+.5)/w,(y+.5)/h)
    normal = sky[64,64].cartesian.xyz.value
    normal = normal/np.linalg.norm(normal)
    lon = math.atan2(normal[1],normal[0])
    east = np.array([-math.sin(lon), math.cos(lon),0.])
    north = np.cross(normal,east)
    xyz = np.moveaxis(sky.cartesian.xyz.value,0,-1)
    z = xyz@normal
    if np.min(z)<=0 or not np.isfinite(xyz).all():
        raise ValueError("comparison_missing")
    tangent = np.stack((-(xyz@east)/z,-(xyz@north)/z),axis=-1)
    extent = np.max(np.abs(tangent),axis=(0,1))
    size = min(2048,round(math.hypot(w,h))+12)
    step = 2*float(max(extent))/(size-8)
    if not math.isfinite(step) or step<=0:
        raise ValueError("comparison_missing")
    width,height = [max(8,int(math.ceil(2*e/step))+6) for e in extent]
    wcs = dict(NAXIS1=width,NAXIS2=height,CTYPE1="RA---TAN",CTYPE2="DEC--TAN",
               CRVAL1=math.degrees(lon)%360,CRVAL2=math.degrees(math.asin(normal[2])),
               CRPIX1=(width+1)/2,CRPIX2=(height+1)/2,CDELT1=-math.degrees(step),CDELT2=math.degrees(step))
    # Align the mesh endpoints to the actual centres of the output pixels.
    grid = (tangent/step+[(width-1)/2,(height-1)/2]).astype(np.float32)
    return wcs, grid


def fetch_cutout(hips,wcs):
    for base in CUTOUTS:
        try:
            response = external_http.get(base+"/hips-image-services/hips2fits",
                params={"hips":hips,"wcs":json.dumps(wcs,separators=(",",":")),"format":"png"},
                timeout=(4,22))
            response.raise_for_status()
            if len(response.content)>32*1024**2:
                raise ValueError("comparison_unavailable")
            with Image.open(io.BytesIO(response.content)) as source:
                if source.format!="PNG" or source.size!=(wcs["NAXIS1"],wcs["NAXIS2"]):
                    raise ValueError("comparison_unavailable")
                return cv2.cvtColor(np.asarray(source.convert("RGBA")),cv2.COLOR_RGBA2BGRA)
        except (requests.RequestException,OSError,ValueError):
            if base==CUTOUTS[-1]:
                raise


def archive_raster(store,record,entry):
    from . import mission_archive
    name=entry["id"]
    if name in hubble.PLATES:
        return hubble.plate_image(store,name), hubble.window_geometry(store,record,name)
    if name.startswith("skymap-"):
        path=skymap.image_file(store,name[7:],entry["digest"])
        return cv2.imread(str(path)),skymap.image_registration(store,record,entry)
    image,matrix,_=mission_archive.registered_cutout(store,record,entry)
    return image,matrix


def compare(store,record,choice):
    field=field_for(store,record)
    archive=choice.startswith("archive-")
    if archive:
        item=next((v for v in colour_archives(store,record) if "archive-"+digest(v)==choice),None)
    else:
        item=next((v for v in surveys(field) if v["id"]==choice),None)
    if item is None:
        raise ValueError("comparison_unavailable")
    longest=max(record["width"],record["height"])
    factor=min(1.,(2560 if archive else 1536)/longest)
    w,h=[max(2,round(record[k]*factor)) for k in ("width","height")]
    token=digest(["comparison-v1",field,(record.get("gaia") or {}).get("wcs_header"),
                  record.get("sha256",{}).get("final"),record.get("fits"),choice,w,h])
    folder=store.path(f"objects/{record.get('storage_id',record['id'])}/comparison")
    path=folder/(token+".webp")
    with LOCKS[int(token[:2],16)%len(LOCKS)], WORKERS:
        if not path.is_file():
            if archive:
                image,matrix=archive_raster(store,record,item)
                if image is None or matrix is None or not np.isfinite(matrix).all():
                    raise ValueError("comparison_missing")
                sx,sy=w/record["width"],h/record["height"]
                registration=np.array([[sx,0,(sx-1)/2],[0,sy,(sy-1)/2],[0,0,1]])@matrix
                rgba=cv2.cvtColor(image,cv2.COLOR_BGR2BGRA)
                rgba[image.max(axis=2)==0,3]=0
                result=cv2.warpPerspective(rgba,registration,(w,h))
            else:
                wcs,grid=survey_grid(store,record,field,w,h)
                raw=fetch_cutout(item["hips"],wcs)
                # The mesh is defined at both endpoints, unlike the usual half-pixel resize.
                gy,gx=np.mgrid[0:h,0:w].astype(np.float32)
                pixels=cv2.remap(grid,gx*(128/(w-1)),gy*(128/(h-1)),cv2.INTER_LINEAR,
                                 borderMode=cv2.BORDER_REPLICATE)
                result=cv2.remap(raw,pixels,None,cv2.INTER_LINEAR)
            if np.count_nonzero(result[:,:,3]>128)<4:
                raise ValueError("comparison_no_coverage")
            folder.mkdir(parents=True,exist_ok=True)
            tmp=folder/(uuid.uuid4().hex+".webp")
            try:
                if not cv2.imwrite(str(tmp),result,[cv2.IMWRITE_WEBP_QUALITY,94]):
                    raise OSError("Comparison image could not be saved")
                os.replace(tmp,path)
            finally:
                tmp.unlink(missing_ok=True)
        with Image.open(path) as image:
            mask=image.getchannel("A") if "A" in image.getbands() else None
            if mask is None:
                coverage,bounds=1.,[0.,0.,1.,1.]
            else:
                valid=cv2.threshold(np.asarray(mask),128,255,cv2.THRESH_BINARY)[1]
                x,y,width,height=cv2.boundingRect(valid)
                coverage=cv2.countNonZero(valid)/(w*h)
                bounds=[x/w,y/h,(x+width)/w,(y+height)/h]
    corners=SkyCoord(*np.asarray(field["corners"]).T,unit="deg")
    return path, float(corners[0].separation(corners[1]).arcsec/w),coverage,bounds

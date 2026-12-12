"""Checks for sky registration, survey selection, and partial-field overlays."""
import cv2
import numpy as np
import pytest
from astropy.io.fits import Header
from astropy.wcs import WCS

from astroweb import comparison_quality as quality
from astroweb import comparison_sources as sources
from astroweb.store import Store


def capture():
    wcs = WCS(naxis=2)
    wcs.wcs.ctype = ["RA---TAN","DEC--TAN"]
    wcs.wcs.crpix = [80.5, 60.5]
    wcs.wcs.crval = [359.98, 54.]
    wcs.wcs.cd = [[.004, .002], [.002, -.004]]
    corners = wcs.pixel_to_world([-.5,159.5,159.5,-.5],[-.5,-.5,119.5,119.5])
    return dict(id="TEST",width=160,height=120,sha256={"final":"one"},
                gaia=dict(status="solved",digest="one",
                          corners=np.column_stack((corners.ra.deg,corners.dec.deg)).tolist(),
                          wcs_header=wcs.to_header().tostring(sep="\n",padding=False,endcard=False)))


def test_reflected_rotated_survey_grid_at_ra_seam():
    record=capture()
    field=sources.field_for(None,record)
    wcs,grid=sources.survey_grid(None,record,field,160,120)
    output=WCS(wcs)
    pts=grid[[0,0,-1,-1],[0,-1,-1,0]]
    world=output.pixel_to_world(pts[:,0],wcs["NAXIS2"]-1-pts[:,1])
    own=WCS(Header.fromstring(record["gaia"]["wcs_header"],sep="\n"))
    expected=own.pixel_to_world([0,159,159,0],[0,0,119,119])
    assert world.separation(expected).arcsec.max()<.002
    assert min(expected.ra.deg)<1 and max(expected.ra.deg)>359


def test_partial_cutout_is_measured_and_cached(tmp_path,monkeypatch):
    store=Store(tmp_path)
    record=capture()
    def cutout(name,wcs):
        assert name=="CDS/P/DSS2/color"
        image=np.zeros((wcs["NAXIS2"],wcs["NAXIS1"],4),np.uint8)
        image[:, :wcs["NAXIS1"]//2] = [220,110,30,255]
        return image

    monkeypatch.setattr(sources,"fetch_cutout",cutout)
    monkeypatch.setattr(sources,"archive_fields",lambda *_:[])
    key=next(sources.surveys(sources.field_for(store, record)))["id"]
    path,_,coverage,bounds=sources.compare(store,record,key)
    assert .48<coverage<.52 and bounds[0]>0
    assert cv2.imread(str(path),cv2.IMREAD_UNCHANGED).shape==(120,160,4)
    monkeypatch.setattr(sources,"fetch_cutout",lambda *_:pytest.fail("cache miss"))
    assert sources.compare(store,record,key)[0]==path
    with pytest.raises(ValueError,match="comparison_unavailable"):
        sources.compare(store,record,"hips-"+"0"*32)


def test_empty_survey_is_not_saved(tmp_path,monkeypatch):
    store=Store(tmp_path)
    monkeypatch.setattr(sources,"surveys",lambda *_:[{"id":"test","hips":"example"}])
    monkeypatch.setattr(sources,"fetch_cutout",lambda _,wcs:np.zeros((wcs["NAXIS2"],wcs["NAXIS1"],4),np.uint8))
    with pytest.raises(ValueError,match="comparison_no_coverage"):
        sources.compare(store,capture(),"test")
    assert not list(tmp_path.rglob("*.webp"))


def star_field(seed=42):
    rng = np.random.default_rng(seed)
    field = np.zeros((800, 1280, 3), np.uint8)
    field[:, :, 0] = np.linspace(20, 230, 1280)
    field[:, :, 1] = np.linspace(10, 170, 1280)
    field[:, :, 2] = np.linspace(100, 25, 800)[:, None]
    for point in rng.integers([5, 5], [1275, 795], (800, 2)):
        cv2.circle(field, tuple(point), 2, (255, 255, 255), -1)
    return cv2.GaussianBlur(field, (5, 5), .7)


def test_require_same_sky_across_frame():
    own = star_field()
    assert quality.assess(own, own[:, :, ::-1]) > 500
    assert not quality.assess(own, star_field(24))
    assert not quality.assess(own, np.roll(own, 6, axis=1))
    assert not quality.assess(own, cv2.flip(own, 1))
    partial = star_field(24)
    partial[:400] = own[:400]
    assert not quality.assess(own, partial)


def test_require_colour_detail_resolution_and_coverage():
    own = star_field()
    gray = cv2.cvtColor(own, cv2.COLOR_BGR2GRAY)
    assert not quality.assess(own, cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR))
    assert not quality.assess(own, cv2.GaussianBlur(own, (0, 0), 9))
    assert not quality.assess(own, own[::2, ::2])
    partial = cv2.cvtColor(own, cv2.COLOR_BGR2BGRA)
    partial[:, :128, 3] = 0
    assert not quality.assess(own, partial)
    gap = own.copy()
    gap[350:450, 580:700] = 0
    assert not quality.assess(own, gap)


def test_list_only_verified_local_files(tmp_path, monkeypatch):
    store = Store(tmp_path)
    record = dict(capture(), poster="own.png")
    assert cv2.imwrite(str(tmp_path/"own.png"), star_field())
    assert cv2.imwrite(str(tmp_path/"wrong.png"), star_field(6))
    inputs = ["broken", "allwise", "wrong", "good", "b", "c", "d", "e"]
    monkeypatch.setattr(quality, "candidates", lambda *_: ({"id": name} for name in inputs))
    monkeypatch.setattr(quality, "comparison_image", lambda *_: (tmp_path/"wrong.png", 1.))
    calls = []

    def compare(store, record, name):
        calls.append(name)
        if name == "broken":
            raise OSError()
        path = tmp_path / ("wrong.png" if name == "wrong" else "own.png")
        return path, 1., 1., [0., 0., 1., 1.]

    monkeypatch.setattr(quality, "compare", compare)
    service = quality.Selection(store)
    try:
        assert service.choices(record) == dict(checking=True, items=[])
        service.pool.submit(lambda: None).result(timeout=10)
        result = service.choices(record)
        assert not result["checking"]
        assert [item["id"] for item in result["items"]] == ["good", "b", "c", "d"]
        assert calls == ["broken", "wrong", "good", "b", "c", "d"]
        assert "file" not in result["items"][0]
        assert service.lookup(record, "good")["matches"] > 500
        assert service.lookup(record, "allwise") is None
        assert service.lookup(record, "wrong") is None
        assert service.lookup(dict(record, id="other"), "good") is None
        (tmp_path/"own.png").unlink()
        assert service.lookup(record, "good") is None
    finally:
        service.shutdown()

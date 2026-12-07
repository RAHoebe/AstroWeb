"""Plate solving must survive an unavailable or malformed Gaia mirror."""
import io
from types import SimpleNamespace

import numpy as np
import pytest
import requests
from astropy.table import Table

from astroweb import gaia, gaia_catalogue
from astroweb.store import Store


@pytest.mark.parametrize("failure", ["timeout", "invalid-csv", "missing-columns"])
def test_alignment_falls_back_to_another_mirror_and_caches_sorted_columns(tmp_path, monkeypatch, failure):
    output = io.StringIO()
    Table(dict(ra=[11., 10., np.nan], dec=[41., 40., 39.], phot_g_mean_mag=[12., 9., 8.])).write(output, format="ascii.csv")
    payload = output.getvalue().encode()
    calls = []

    def get(endpoint, **kwargs):
        assert "gaiadr4.gaia_source" in (kwargs.get("params") or kwargs["data"])["QUERY"]
        calls.append(endpoint)
        if len(calls) == 1:
            if failure == "timeout":
                raise requests.Timeout("Catalogue handshake timed out")
            if failure == "invalid-csv":
                return SimpleNamespace(content=b"<html>Maintenance</html>", raise_for_status=lambda: None)
            missing = io.StringIO()
            Table(dict(other=[1])).write(missing, format="ascii.csv")
            return SimpleNamespace(content=missing.getvalue().encode(), raise_for_status=lambda: None)
        return SimpleNamespace(content=payload, raise_for_status=lambda: None)

    monkeypatch.setattr(gaia_catalogue.external_http, "post", get)
    monkeypatch.setattr(gaia_catalogue.external_http, "get", get)
    store = Store(tmp_path)
    result, release = gaia.catalog_stars(store, 10, 41, 1.5)
    assert release == "DR4"
    np.testing.assert_allclose(result, [[10, 40, 9], [11, 41, 12]])
    assert calls == list(gaia_catalogue.ENDPOINTS[:2])
    np.testing.assert_allclose(gaia.catalog_stars(store, 10, 41, 1.5)[0], result)
    assert len(calls) == 2


def test_failed_mirrors_do_not_cache_an_empty_catalogue(tmp_path, monkeypatch):
    calls = []

    def unavailable(*args, **kwargs):
        calls.append(1)
        raise requests.ConnectionError("Offline")

    monkeypatch.setattr(gaia_catalogue.external_http, "post", unavailable)
    monkeypatch.setattr(gaia_catalogue.external_http, "get", unavailable)
    store = Store(tmp_path)
    for _ in range(2):
        with pytest.raises(requests.ConnectionError):
            gaia.catalog_stars(store, 10, 41, 1.5)
    assert len(calls) == 2 * len(gaia_catalogue.ENDPOINTS)
    store.put("settings", "gaia-dr3:10.000000:41.000000:1.5000", [[10, 41, 9]])
    rows, release = gaia.catalog_stars(store, 10, 41, 1.5)
    assert rows.tolist() == [[10, 41, 9]] and release == "DR3"
    assert store.get("settings", "gaia-dr4:10.000000:41.000000:1.5000") is None


def test_verified_fits_is_a_seed_for_gaia_with_independent_stars():
    from astropy.wcs import WCS

    rng = np.random.default_rng(6946)
    width, height = 1200, 1500
    pixels = rng.uniform([0, 0], [width-1, height-1], size=(440, 2))
    header = WCS(naxis=2)
    header.wcs.ctype = ["RA---TAN", "DEC--TAN"]
    header.wcs.crpix = [600, 750]
    header.wcs.crval = [308.8, 60.3]
    header.wcs.cd = [[-.00025, -.00016], [-.00016, .00025]]
    stars = header.pixel_to_world(pixels[:,0], height-1-pixels[:,1])
    catalogue = np.column_stack((stars.ra.deg,stars.dec.deg,np.zeros(len(stars))))
    solved = gaia.fit_field(pixels, catalogue, (308.8,60.3), width, height, (.3,3.),
                           registration=(header,1,-1))
    assert solved is not None and solved["verified"] == 110
    assert solved["median_arcsec"] < .05

from datetime import datetime, timezone

import numpy as np

from astroweb import explorer
from astroweb.app import create_app
from astroweb.solar import CENTRAL_NL


def test_explorer_uses_selected_capture_and_respects_location_privacy(tmp_path, monkeypatch):
    app = create_app(tmp_path, testing=True)
    store = app.extensions["store"]
    client = app.test_client()
    fields = {
        "IC_1396": [[326., 57.], [325., 59.], [322., 58.], [323., 56.]],
        "M_31": [[11., 42.], [9., 42.], [9., 40.], [11., 40.]],
    }
    for index, (id, corners) in enumerate(fields.items()):
        store.put("objects", id, {
            "id": id, "published": True, "sha256": {"final": id}, "metadata": {"name": {"nl": id, "en": id}},
            "gaia": {"status": "solved", "digest": id, "corners": corners},
            "observation": {"date_obs": datetime(2026, 11, 3+index, 20, tzinfo=timezone.utc).isoformat(),
                            "latitude": 51.1+index, "longitude": 5.2+index, "publish_location": False},
        })
    calls = []

    def ephemerides(stamp, lon, lat, elevation, zone, target):
        calls.append((stamp, lon, lat, target))
        return {}, [], {}

    monkeypatch.setattr(explorer, "observing_night", ephemerides)
    for id in fields:
        response = client.get(f"/api/objects/{id}/explorer")
        assert response.status_code == 200 and response.headers["Cache-Control"] == "no-store"
        result = response.get_json()
        assert result["assumed"] and np.allclose(result["location"], CENTRAL_NL[::-1])
        assert result["photo"] == f"/media/{id}/poster"
        assert result["id"] == id
        corners = np.asarray(result["corners"]) @ np.asarray(result["geometry"]["captureMatrix"]).T
        assert np.allclose(corners[:, :2]/corners[:, 2:], explorer.UV, atol=1e-6)
    assert calls[0][0] != calls[1][0] and calls[0][3] != calls[1][3]
    assert np.allclose(calls[0][1:3], CENTRAL_NL[::-1])

    with client.session_transaction() as session:
        session["admin"] = True
    result = client.get("/api/objects/IC_1396/explorer").get_json()
    assert not result["assumed"] and np.allclose(result["location"], [5.2, 51.1])

    anonymous = app.test_client()
    row = store.get("objects", "M_31")["observation"]
    store.update("objects", "M_31", observation={**row, "publish_location": True})
    result = anonymous.get("/api/objects/M_31/explorer").get_json()
    assert not result["assumed"] and np.allclose(result["location"], [6.2, 52.1])
    store.update("objects", "M_31", published=False)
    assert anonymous.get("/api/objects/M_31/explorer").status_code == 404
    assert anonymous.get("/media/M_31/explorer/wide").status_code == 404

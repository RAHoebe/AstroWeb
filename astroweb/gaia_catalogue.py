"""Shared Gaia DR4 TAP access with independent mirrors and exact source IDs."""

import csv
import io

import requests

from . import external_http

RELEASE = "DR4"
SOURCE_TABLE = "gaiadr4.gaia_source"
ARI = "https://gaia.ari.uni-heidelberg.de/tap/sync"
ENDPOINTS = (
    ARI,
    "https://gaia.aip.de/tap/sync",
    "https://gea.esac.esa.int/tap-server/tap/sync",
)


def select(query, columns, *, timeout):
    params = {"REQUEST": "doQuery", "LANG": "ADQL", "QUERY": query, "FORMAT": "csv"}
    for endpoint in ENDPOINTS:
        try:
            if endpoint == ARI:
                response = external_http.post(endpoint, data=params, timeout=timeout)
            else:
                response = external_http.get(endpoint, params=params, timeout=timeout)
            response.raise_for_status()
            # Preserve long source IDs as text on every platform.
            reader = csv.DictReader(
                io.StringIO(response.content.decode("utf-8-sig")), strict=True
            )
            if not set(columns).issubset(reader.fieldnames or ()):
                raise ValueError("Missing Gaia catalogue columns")
            result = []
            for row in reader:
                if None in row or any(row[k] is None for k in columns):
                    raise ValueError("Truncated Gaia catalogue row")
                item = {
                    key: float(row[key]) if row[key].strip() else float("nan")
                    for key in columns
                    if key != "source_id"
                }
                if "source_id" in columns:
                    item["source_id"] = str(int(row["source_id"]))
                result.append(item)
            return result
        except (requests.RequestException, ValueError, csv.Error, OSError) as exc:
            last_error = exc
    raise requests.ConnectionError("Gaia DR4 catalogues unavailable") from last_error

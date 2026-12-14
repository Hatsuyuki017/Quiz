"""Look up bibliographic metadata for a DOI (Crossref) or an arXiv identifier (arXiv API).

Only the identifier the user typed is sent. Nothing from the library leaves the machine.
"""

import json
import re
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

from omni_db import Problem

DOI = re.compile(r"10\.\d{4,9}/[^\s\"<>]+", re.I)
ARXIV = re.compile(r"(?:arxiv:)?((?:\d{4}\.\d{4,5}|[a-z.-]+/\d{7})(?:v\d+)?)", re.I)
AGENT = "Omni-Research/1.0 (personal reference manager)"
ATOM = "{http://www.w3.org/2005/Atom}"
ARXIV_NS = "{http://arxiv.org/schemas/atom}"


def normalize_doi(value):
    match = DOI.search(urllib.parse.unquote(value or ""))
    return match.group(0).rstrip(".").lower() if match else None


def normalize_arxiv(value):
    value = (value or "").strip()
    value = re.sub(r"^https?://(?:www\.)?arxiv\.org/(?:abs|pdf)/", "", value, flags=re.I)
    value = re.sub(r"\.pdf$", "", value, flags=re.I)
    match = ARXIV.fullmatch(value)
    return match.group(1) if match else None


def fetch(url, accept, opener=urllib.request.urlopen):
    request = urllib.request.Request(url, headers={"Accept": accept, "User-Agent": AGENT})
    try:
        with opener(request, timeout=12) as response:
            return response.read(4 * 1024 * 1024)
    except urllib.error.HTTPError as exc:
        raise Problem("metadata_not_found" if exc.code == 404 else "metadata_unavailable", 404 if exc.code == 404 else 502) from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise Problem("metadata_unavailable", 502) from None


def crossref(doi, opener=urllib.request.urlopen):
    body = json.loads(fetch("https://api.crossref.org/works/" + urllib.parse.quote(doi, safe="/"),
                            "application/json", opener))
    work = body.get("message", {})

    def first(key):
        value = work.get(key) or []
        return value[0] if isinstance(value, list) and value else (value if isinstance(value, str) else "")

    authors = []
    for person in work.get("author", []) or []:
        name = " ".join(x for x in (person.get("given"), person.get("family")) if x) or person.get("name", "")
        if name:
            authors.append(name)
    year = None
    for key in ("published-print", "published-online", "issued", "created"):
        parts = (work.get(key) or {}).get("date-parts") or []
        if parts and parts[0] and parts[0][0]:
            year = int(parts[0][0])
            break
    abstract = re.sub(r"<[^>]+>", "", work.get("abstract", "") or "").strip()
    kind = work.get("type", "")
    return {"title": first("title"), "authors": authors, "year": year, "doi": doi,
            "venue": first("container-title"), "abstract": abstract,
            "type": {"journal-article": "article", "proceedings-article": "inproceedings",
                     "posted-content": "preprint", "book-chapter": "incollection"}.get(kind, "misc"),
            "volume": work.get("volume", ""), "issue": work.get("issue", ""), "pages": work.get("page", ""),
            "publisher": work.get("publisher", ""), "url": work.get("URL", "") or "https://doi.org/" + doi}


def arxiv(identifier, opener=urllib.request.urlopen):
    raw = fetch("https://export.arxiv.org/api/query?id_list=" + urllib.parse.quote(identifier),
                "application/atom+xml", opener)
    root = ET.fromstring(raw)
    entry = root.find(ATOM + "entry")
    if entry is None or entry.find(ATOM + "title") is None:
        raise Problem("metadata_not_found", 404)

    def text(node, key):
        found = node.find(key)
        return re.sub(r"\s+", " ", found.text or "").strip() if found is not None and found.text else ""

    title = text(entry, ATOM + "title")
    if not title or title.lower() == "error":
        raise Problem("metadata_not_found", 404)
    published = text(entry, ATOM + "published")
    doi = text(entry, ARXIV_NS + "doi")
    return {"title": title, "authors": [text(a, ATOM + "name") for a in entry.findall(ATOM + "author")],
            "year": int(published[:4]) if published[:4].isdigit() else None, "arxiv": identifier,
            "doi": normalize_doi(doi) or "", "venue": text(entry, ARXIV_NS + "journal_ref") or "arXiv",
            "abstract": text(entry, ATOM + "summary"), "type": "preprint",
            "url": "https://arxiv.org/abs/" + identifier,
            "pdf": "https://arxiv.org/pdf/" + identifier}


def lookup(value, opener=urllib.request.urlopen):
    value = (value or "").strip()[:300]
    identifier = normalize_arxiv(value)
    if identifier and not normalize_doi(value):
        return arxiv(identifier, opener)
    doi = normalize_doi(value)
    if doi:
        if doi.startswith("10.48550/arxiv."):
            return arxiv(doi.split("arxiv.", 1)[1], opener)
        return crossref(doi, opener)
    raise Problem("invalid_identifier", 422)

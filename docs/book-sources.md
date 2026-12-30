# Calibre-Web uploads and Light Novel catalog sources

## Uploading local library books to Calibre-Web

Open **Import → Import from calibre-web**, connect to the server, and choose **Upload local books**. ReadAny signs in through the Calibre-Web web form, keeps the resulting server session and CSRF token, then sends the selected local file to `POST /upload` as `btn-upload`.

The Calibre-Web account needs upload permission. ReadAny does not change the uploaded file's metadata; Calibre-Web reads the title and author from the EPUB or PDF itself.

## Light Novel catalog contract

The Light Novel source uses a small declarative JSON format rather than executing remote plugins. A source URL may point to a static manifest or to a service that returns the current page. Relative links resolve against the returned page URL.

```json
{
  "version": 1,
  "title": "Authorized Light Novels",
  "searchTemplate": "/api/search?q={query}",
  "navigation": [
    { "title": "Latest", "href": "/api/latest" }
  ],
  "books": [
    {
      "id": "novel-1",
      "title": "Example Novel",
      "author": "Example Author",
      "summary": "Optional description",
      "language": "zh",
      "downloads": [
        { "title": "EPUB", "href": "/files/novel-1.epub", "format": "epub" },
        { "title": "PDF", "href": "/files/novel-1.pdf", "format": "pdf" }
      ]
    }
  ],
  "next": "/api/catalog?page=2"
}
```

`books`, `navigation`, and `downloads` are optional arrays. Downloads must resolve to HTTP(S) URLs and currently support EPUB and PDF files up to 300 MB. ReadAny validates the downloaded file signature before importing it. Optional collection credentials use HTTP Basic authentication only for URLs on the catalog's own origin.

The endpoint should be operated by the user or serve works they are authorized to distribute. This format is intentionally data-only; it does not execute LightNovelReader plugins or scrape third-party websites.

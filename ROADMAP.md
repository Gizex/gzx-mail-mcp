# GZX Mail maintenance priorities

These are proposed checks for contributors. A passing unit test covers the fixture it runs. A desktop report covers one combination of versions and settings. Neither establishes support for an entire platform.

| Area | What would help | Evidence to include |
| --- | --- | --- |
| Desktop compatibility | Try a local Streamable HTTP client on Linux or macOS, or another Thunderbird build within the [manifest range](store/manifest.json). | [Run the desktop checks](docs/verification.md#check-a-desktop-client) and share the exact versions and outcome. |
| Thread accuracy | Reproduce a false positive or missed reply with aliases, mixed languages or a subject change. | Add an invented thread to [review tests](test/review.test.mjs). Name the expected message IDs and explain which reply or recipient changes the result. |
| Document extraction | Compare a small text PDF and a scan of the same invented text, particularly mixed English and Cyrillic. | Extend [document tests](test/web-documents.test.mjs) with generated input, expected words and a fallback check. Keep private files out of fixtures. |

## Before a release

- Check the [Thunderbird release range](.github/workflows/compatibility.yml) and document which versions have actually been tested in [setup](docs/store.md).
- Run the [CI checks](.github/workflows/test.yml), rebuild the XPI from the matching review archive and compare the bytes. Follow the [release review](CONTRIBUTING.md#release-review) and [desktop checklist](docs/review.md).
- Review grant changes, revocation and partial results with synthetic data. Update both READMEs and the [changelog](CHANGELOG.md) for user-visible changes.

[Report a bug](https://github.com/Gizex/gzx-mail-mcp/issues/new?template=bug.yml) · [Suggest a workflow](https://github.com/Gizex/gzx-mail-mcp/issues/new?template=feature.yml) · [Report a security concern privately](SECURITY.md)

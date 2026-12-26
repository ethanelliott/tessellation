# Documentation website

The website is made from what is already in the repository. Its pages are
rewritten on each build, so change the source instead:

| On the site   | Comes from                                                       |
| ------------- | ---------------------------------------------------------------- |
| Guide         | [`docs/`](../../docs) and the packages' READMEs                  |
| API reference | The JSDoc on what the packages export                            |
| Home page     | [`content/index.md`](content/index.md) and [`samples/`](samples) |

```sh
bun nx serve docs # at http://localhost:5173, after a change run: bun nx generate docs
bun nx build docs # to apps/docs/dist
```

[`src/contents.mts`](src/contents.mts) lists the pages. The long READMEs are split
into a page for each `##` section, so a new section needs a line there. The build
fails when a section is on no page, or a link points nowhere.

The picture at the top of the home page is drawn with WebGL, in
[`.vitepress/theme/mesh`](.vitepress/theme/mesh). It holds still for visitors
who prefer reduced motion. Those who have no graphics card or no JavaScript see
[`mesh.svg`](content/public/mesh.svg), a copy of the assembled picture.

## Publishing

The [Docs workflow](../../.github/workflows/docs.yml) publishes to GitHub Pages
after each stable release. Run it by hand to publish what is on `main` sooner,
which then says that it is for the next version. It needs Settings → Pages →
Source to be "GitHub Actions".

# dihedra-png

Lets the `dihedra` command write PNG and GIF files without a browser: `npm install dihedra dihedra-png`. It is a package of its own because the renderer and the fonts are many times larger than Dihedra itself, and only this needs them.

PNG files are rendered by [resvg](https://github.com/thx/resvg-js) (MPL-2.0). `fonts/` holds Liberation Sans, under the [SIL Open Font License](fonts/LICENSE).

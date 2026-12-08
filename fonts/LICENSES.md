# Bundled fonts

The fonts in this folder are included so the text tool works offline, without
reading the PC's font library.

All of them are licensed under the **SIL Open Font License 1.1 (OFL-1.1)**, which
permits embedding and redistribution with the licence and copyright notice. Each
family's licence and copyright line is in `licenses/`; the full licence text is
`OFL.txt`.

| Family | Source package | Licence file |
|---|---|---|
| inter | @fontsource/inter | licenses/inter-OFL.txt |
| roboto | @fontsource/roboto | licenses/roboto-OFL.txt |
| open-sans | @fontsource/open-sans | licenses/open-sans-OFL.txt |
| lato | @fontsource/lato | licenses/lato-OFL.txt |
| montserrat | @fontsource/montserrat | licenses/montserrat-OFL.txt |
| oswald | @fontsource/oswald | licenses/oswald-OFL.txt |
| merriweather | @fontsource/merriweather | licenses/merriweather-OFL.txt |
| playfair-display | @fontsource/playfair-display | licenses/playfair-display-OFL.txt |
| lobster | @fontsource/lobster | licenses/lobster-OFL.txt |
| bebas-neue | @fontsource/bebas-neue | licenses/bebas-neue-OFL.txt |

Source: Google Fonts, packaged by @fontsource and fetched from jsDelivr.

## How they load

`fonts.css` declares each family with `@font-face`. The app renders bundled
text with the browser's own renderer and traces it into outlines, because browser
JavaScript cannot read local font files from a `file://` page. That keeps the
whole thing offline with no build step.

## Adding more

Drop another `.woff` in this folder, add an `@font-face` block to
`fonts.css`, and add the family name to `BUNDLED_FONTS` in `js/app.js`.
Only use fonts whose licence allows redistribution (OFL, Apache 2.0, public
domain). Windows system fonts such as Arial or Calibri may not be bundled.

# Körkép

Vezetett körbefényképezés telefonnal, és körbeforgatható, bejárható 360°-os nézet szobáról, nagy térről, udvarról.
Minden kép és számítás a telefonon marad, az app semmit nem tölt fel.

## Futtatás
A kamera csak https:// címről működik, ezért az appot GitHub Pages szolgálja ki:
Settings > Pages > Deploy from a branch > main, /(root) > Save.

## Fájlok
- `index.html` – a felület
- `app.js` – képernyők, tárolás, a fotózás vezetése
- `stitch.js` – képösszefűző motor (háttérszálon fut)
- `plan.js` – alaprajz: a bejelölt sarkokból és a szalaggal mért hosszakból számol és rajzol szobát, és a közös ajtóknál házzá illeszti őket
- `viewer.js` – körbeforgatható nézet; a megosztott HTML-fájlba is ez kerül
- `sw.js`, `manifest.webmanifest`, `icon-*.png` – telepíthető, internet nélkül is induló app

## Ha egy körkép rosszul sikerül
Az állópont menüjében: Nyers képek mentése (ZIP). Ebből az illesztés pontosan megismételhető és javítható.

# Spotify Mini

Compact always-on-top Spotify widget for Windows 10/11 and macOS.

## Run it (needs Node.js 18+ only for building)
    npm install
    npm start

## Build a standalone app (no Python/Node needed to run it)
    npm run dist:win    # on Windows -> dist/Spotify Mini x.x.x.exe (portable) + installer
    npm run dist:mac    # on a Mac   -> dist/Spotify Mini-x.x.x.dmg

Windows builds must be made on Windows, Mac builds on a Mac.

## First launch
Your browser opens to approve access. In the Spotify developer dashboard, the app must have
this redirect URI:  http://127.0.0.1:8888/callback

No client secret is used. Spotify Premium is required for the playback controls.

## Using it
- Drag anywhere on the widget to move it.
- Hover: lyrics / queue / close icons appear in the top-right corner.
- Lyrics are hidden by default and only load when you press the lyrics icon.
- Click or drag the bottom bar to seek.
- Window transparency: change --alpha in renderer/style.css.

## macOS note
Unsigned apps are blocked the first time: right-click the app and choose Open.

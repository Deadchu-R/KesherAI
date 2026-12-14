# My places

Open **Work → My places** or follow `#/places` in chat. Pins, tags, visit state and notes live in this browser's local storage. Clearing site data removes them. Reopen the local regional file after reloading.

Choose a PMTiles v3 vector archive with uncompressed or gzip directories and MVT tiles. The viewer reads ranges from the selected file. It never requests remote tiles, fonts or sprites. The built-in canvas renderer draws lines and polygons without labels. The optional MapLibre GL JS browser bundle must be served by the app at `/maps/maplibre-gl.js` and expose `window.maplibregl`. It is not included. The MapLibre style uses common OpenMapTiles and Protomaps layer names.

Add a pin manually or import an extraction as one JSON object or an array. Only the name and decimal coordinates are required.

```json
[{"name":"Lookout","lat":32.1,"lon":34.8,"tags":["walk"],"tried":false,"note":"Sunset view"}]
```

Review each extraction before saving. Locations within 30 metres are suggested for merging, or within 150 metres when names match. Choose the saved location to retain its coordinates and name, combine tags and notes and preserve any visit. Keep separate saves another pin. Skip discards just this extraction.

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import type { Point } from "../lib/location";

/**
 * A free map that needs no Google account, billing or key: OpenStreetMap data drawn by MapLibre
 * (an open-source map library) inside a web view, with map tiles from OpenFreeMap. Used on Android
 * whenever the app was built without a Google Maps key.
 */

export type OsmMarker = {
  id: string;
  lat: number;
  lng: number;
  /** Fill colour of the round marker. */
  color: string;
  /** A short label drawn in the marker: an emoji or one or two letters. */
  glyph?: string;
  /** Draw an arrow pointing this way (degrees clockwise from north) instead of the glyph. */
  heading?: number | null;
  /** A teardrop pin rather than a round dot (pickup, drop-off, "you are here"). */
  pin?: boolean;
  title?: string;
  description?: string;
};

export type OsmMapHandle = { flyTo: (p: Point, zoom?: number) => void };

type Props = {
  center: Point;
  zoom?: number;
  markers?: OsmMarker[];
  /** Report the map's centre each time it stops moving (the pin picker). */
  onCenter?: (p: Point) => void;
  /** Keep the camera on `center`/`zoom` whenever they change (otherwise only the first time). */
  follow?: boolean;
  accessibilityLabel?: string;
};

const MAPLIBRE = "https://unpkg.com/maplibre-gl@4.7.1/dist";
const MAPLIBRE_MIRROR = "https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist";
const STYLE = "https://tiles.openfreemap.org/styles/liberty";

/** Zoom level that shows about `deltaDegrees` of longitude across a phone screen. */
export const zoomForDelta = (deltaDegrees: number) => Math.max(3, Math.min(18, Math.log2(360 / Math.max(deltaDegrees, 0.0005)) - 0.4));

function page(center: Point, zoom: number): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<link rel="stylesheet" href="${MAPLIBRE}/maplibre-gl.css">
<style>
html,body,#map{margin:0;padding:0;width:100%;height:100%;background:#EEF1F4}
.m{width:24px;height:24px;border-radius:50%;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35);
  display:flex;align-items:center;justify-content:center;font:600 13px/1 sans-serif;color:#fff}
.p{width:30px;height:30px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);border:2px solid #fff;
  box-shadow:0 1px 4px rgba(0,0,0,.35)}
.p span{display:block;width:10px;height:10px;border-radius:50%;background:#fff;margin:8px}
.maplibregl-popup-content{font:13px/1.35 sans-serif;padding:8px 10px;border-radius:10px}
.maplibregl-popup-content b{display:block;margin-bottom:2px}
.err{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font:14px sans-serif;color:#556}
</style></head><body><div id="map"></div>
<script>
// Load the map library, trying a second public mirror if the first can't be reached.
function __load(urls){var s=document.createElement('script');s.src=urls[0]+'/maplibre-gl.js';
  s.onload=__start;s.onerror=function(){urls.length>1?__load(urls.slice(1)):__start();};document.head.appendChild(s);}
function __start(){
  var post=function(o){window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify(o));};
  if(!window.maplibregl){document.body.innerHTML='<div class="err">Map needs an internet connection</div>';post({t:'error'});return;}
  var map=new maplibregl.Map({container:'map',style:'${STYLE}',center:[${center.lng},${center.lat}],zoom:${zoom},
    attributionControl:{compact:true},dragRotate:false,pitchWithRotate:false});
  map.touchZoomRotate.disableRotation();
  var live=[];
  function esc(s){return String(s||'').replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
  function el(m){
    var d=document.createElement('div');
    if(m.pin){d.className='p';d.style.background=m.color;d.innerHTML='<span></span>';return d;}
    d.className='m';d.style.background=m.color;
    if(m.heading!==null&&m.heading!==undefined){
      d.innerHTML='<svg width="14" height="14" viewBox="0 0 24 24" style="transform:rotate('+m.heading+'deg)"><path fill="#fff" d="M12 2l7 18-7-4-7 4z"/></svg>';
    }else if(m.glyph){d.textContent=m.glyph;}
    return d;
  }
  window.__markers=function(list){
    live.forEach(function(x){x.remove();});live=[];
    (list||[]).forEach(function(m){
      var mk=new maplibregl.Marker({element:el(m),anchor:m.pin?'bottom':'center',offset:m.pin?[0,-4]:[0,0]}).setLngLat([m.lng,m.lat]);
      if(m.title||m.description){mk.setPopup(new maplibregl.Popup({offset:16,closeButton:false}).setHTML('<b>'+esc(m.title)+'</b>'+esc(m.description)));}
      mk.addTo(map);live.push(mk);
    });
  };
  window.__fly=function(lat,lng,z){map.easeTo({center:[lng,lat],zoom:z===undefined?map.getZoom():z,duration:400});};
  map.on('moveend',function(){var c=map.getCenter();post({t:'center',lat:c.lat,lng:c.lng});});
  map.on('load',function(){post({t:'ready'});});
  map.on('error',function(e){post({t:'mapError',m:String(e&&e.error&&e.error.message||'')});});
}
__load(['${MAPLIBRE}','${MAPLIBRE_MIRROR}']);
</script></body></html>`;
}

export const OsmMap = forwardRef<OsmMapHandle, Props>(function OsmMap(
  { center, zoom = 14, markers = [], onCenter, follow = false, accessibilityLabel }, ref,
) {
  const web = useRef<WebView<unknown>>(null);
  const [ready, setReady] = useState(false);
  // The page is built once, from the first centre; later moves go through flyTo so the map isn't reloaded.
  const [html] = useState(() => page(center, zoom));

  const run = useCallback((js: string) => web.current?.injectJavaScript(`${js};true;`), []);
  useImperativeHandle(ref, () => ({
    flyTo: (p, z) => run(`window.__fly && window.__fly(${p.lat},${p.lng}${z === undefined ? "" : `,${z}`})`),
  }), [run]);

  const payload = useMemo(() => JSON.stringify(markers), [markers]);
  useEffect(() => { if (ready) run(`window.__markers && window.__markers(${payload})`); }, [ready, payload, run]);
  useEffect(() => {
    if (ready && follow) run(`window.__fly && window.__fly(${center.lat},${center.lng},${zoom})`);
  }, [ready, follow, center.lat, center.lng, zoom, run]);

  const onMessage = (e: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(e.nativeEvent.data) as { t: string; lat?: number; lng?: number };
      if (msg.t === "ready") setReady(true);
      else if (msg.t === "center" && onCenter && msg.lat !== undefined && msg.lng !== undefined) onCenter({ lat: msg.lat, lng: msg.lng });
    } catch {
      // Ignore anything that isn't ours.
    }
  };

  return (
    <View style={StyleSheet.absoluteFill} accessibilityLabel={accessibilityLabel}>
      <WebView<unknown>
        ref={web}
        originWhitelist={["*"]}
        source={{ html, baseUrl: "https://tiles.openfreemap.org/" }}
        onMessage={onMessage}
        javaScriptEnabled
        domStorageEnabled
        scrollEnabled={false}
        overScrollMode="never"
        setSupportMultipleWindows={false}
        style={{ backgroundColor: "#EEF1F4" }}
      />
    </View>
  );
});

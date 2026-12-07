"use client";

import "ol/ol.css";
import { useEffect, useMemo, useRef, useState } from "react";
import Map from "ol/Map";
import View from "ol/View";
import TileLayer from "ol/layer/Tile";
import VectorLayer from "ol/layer/Vector";
import VectorSource from "ol/source/Vector";
import OSM from "ol/source/OSM";
import XYZ from "ol/source/XYZ";
import Feature from "ol/Feature";
import type { FeatureLike } from "ol/Feature";
import { Polygon, LineString, Point } from "ol/geom";
import { Style, Stroke, Fill, Circle as CircleStyle } from "ol/style";
import { fromLonLat, toLonLat } from "ol/proj";
import { getArea } from "ol/sphere";
import { defaults as defaultControls } from "ol/control";
import type { Coordinate } from "ol/coordinate";
import {
  ArrowRight,
  Crosshair,
  Frame,
  Hand,
  Layers,
  Loader2,
  MapPin,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  Redo2,
  RotateCcw,
  Shapes,
  Undo2,
} from "lucide-react";

type Mode = "grab" | "add";
type Basemap = "osm" | "sat";
/** polygon: click the plot's corners · point: one location plus the plot's area. */
type Shape = "polygon" | "point";

/** EUDR allows a single point instead of a polygon for plots up to 4 ha. */
const POINT_MAX_HA = 4;
const POINT_DEFAULT_HA = 1;

/**
 * Square of `areaHa` centred on `center` (EPSG:3857). Web Mercator stretches distances by
 * 1/cos(latitude), so the side is scaled to keep the true ground area.
 */
function squareAround(center: Coordinate, areaHa: number): Coordinate[] {
  const [x, y] = center;
  const square = (half: number): Coordinate[] => [
    [x - half, y + half],
    [x + half, y + half],
    [x + half, y - half],
    [x - half, y - half],
  ];
  const lat = (toLonLat(center)[1] * Math.PI) / 180;
  let half = Math.sqrt(areaHa * 10_000) / 2 / Math.cos(lat);
  // One correction against the geodesic area, so the square has exactly the area entered.
  const ring = square(half);
  const measured = getArea(new Polygon([[...ring, ring[0]]]), { projection: "EPSG:3857" });
  if (measured > 0) half *= Math.sqrt((areaHa * 10_000) / measured);
  return square(half);
}

/** "lat, long" pairs, one per line (or separated by ";"). Returns null on any bad pair. */
function parseLatLong(text: string): [number, number][] | null {
  const pairs = text
    .split(/[\n;]+/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!pairs.length) return null;
  const out: [number, number][] = [];
  for (const pair of pairs) {
    const parts = pair.split(/[\s,]+/).filter(Boolean).map(Number);
    if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n))) return null;
    const [lat, lon] = parts;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    out.push([lat, lon]);
  }
  return out;
}

// Default view centered on a palm-oil region in Riau, Indonesia.
const DEFAULT_CENTER: [number, number] = [101.45, 0.51];
const DEFAULT_ZOOM = 12;

const GOOGLE_SAT_URL =
  "https://mt{0-3}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}";

export type PlotMapProps = {
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  /** Footer CTA — only rendered in the fullscreen floating card. */
  onRunAnalysis?: () => void;
  /** Reports the plot polygon (EPSG:3857) and a suggested name to the parent. */
  onPolygonChange?: (coords: Coordinate[], name?: string) => void;
};

export default function PlotMap({
  isFullscreen,
  onToggleFullscreen,
  onRunAnalysis,
  onPolygonChange,
}: PlotMapProps) {
  const mapElRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<Map | null>(null);
  const sourceRef = useRef<VectorSource | null>(null);
  const osmRef = useRef<TileLayer<OSM> | null>(null);
  const satRef = useRef<TileLayer<XYZ> | null>(null);
  const modeRef = useRef<Mode>("add");

  const [mode, setMode] = useState<Mode>("add");
  const [basemap, setBasemap] = useState<Basemap>("osm");
  const shapeRef = useRef<Shape>("polygon");
  const [shape, setShape] = useState<Shape>("polygon");
  const [coords, setCoords] = useState<Coordinate[]>([]);
  const [redo, setRedo] = useState<Coordinate[]>([]);
  const [point, setPoint] = useState<Coordinate | null>(null);
  const [pointHa, setPointHa] = useState(String(POINT_DEFAULT_HA));
  const [latLong, setLatLong] = useState("");
  const [latLongError, setLatLongError] = useState("");
  const [locating, setLocating] = useState(false);

  // Keep refs in sync so the (once-bound) click handler reads the live mode and shape.
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  useEffect(() => {
    shapeRef.current = shape;
  }, [shape]);

  const haValue = Number(pointHa);
  const haOk = Number.isFinite(haValue) && haValue > 0 && haValue <= POINT_MAX_HA;
  // In point mode the plot is a square of the given area around the point.
  const pointSquare = useMemo(() => (point && haOk ? squareAround(point, haValue) : null), [point, haOk, haValue]);
  const plotCoords = shape === "polygon" ? coords : (pointSquare ?? []);

  // Report the plot upward without re-binding on every parent render.
  const onPolygonChangeRef = useRef(onPolygonChange);
  onPolygonChangeRef.current = onPolygonChange;
  useEffect(() => {
    onPolygonChangeRef.current?.(plotCoords, shape === "point" ? `point_plot_${haValue}ha` : undefined);
    // plotCoords is derived from these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coords, pointSquare, shape]);

  /* ----------------------------- map init ----------------------------- */
  useEffect(() => {
    if (!mapElRef.current || mapRef.current) return;

    const source = new VectorSource();
    sourceRef.current = source;

    const vector = new VectorLayer({
      source,
      style: featureStyle,
    });

    const osm = new TileLayer({ source: new OSM(), visible: true });
    const sat = new TileLayer({
      source: new XYZ({
        url: GOOGLE_SAT_URL,
        maxZoom: 20,
        crossOrigin: "anonymous",
        attributions: "Imagery © Google",
      }),
      visible: false,
    });
    osmRef.current = osm;
    satRef.current = sat;

    const map = new Map({
      target: mapElRef.current,
      layers: [osm, sat, vector],
      controls: defaultControls({ zoom: false, rotate: false }),
      view: new View({
        center: fromLonLat(DEFAULT_CENTER),
        zoom: DEFAULT_ZOOM,
      }),
    });
    mapRef.current = map;

    // Inline so TS infers the MapBrowserEvent type from the "click" overload.
    map.on("click", (evt) => {
      if (modeRef.current !== "add") return;
      if (shapeRef.current === "point") {
        setPoint(evt.coordinate);
        return;
      }
      setCoords((prev) => [...prev, evt.coordinate]);
      setRedo([]);
    });

    return () => {
      map.setTarget(undefined);
      mapRef.current = null;
    };
  }, []);

  /* ----------------- redraw sketch features on coord change ----------- */
  useEffect(() => {
    const source = sourceRef.current;
    if (!source) return;
    source.clear();

    if (shape === "point") {
      if (pointSquare) source.addFeature(new Feature(new Polygon([[...pointSquare, pointSquare[0]]])));
      if (point) source.addFeature(new Feature(new Point(point)));
      return;
    }
    if (coords.length >= 3) {
      source.addFeature(
        new Feature(new Polygon([[...coords, coords[0]]])),
      );
    } else if (coords.length === 2) {
      source.addFeature(new Feature(new LineString(coords)));
    }
    // vertex dots
    for (const c of coords) {
      source.addFeature(new Feature(new Point(c)));
    }
  }, [coords, shape, point, pointSquare]);

  /* ------------------------- basemap switching ------------------------ */
  useEffect(() => {
    osmRef.current?.setVisible(basemap === "osm");
    satRef.current?.setVisible(basemap === "sat");
  }, [basemap]);

  /* ----------- resize the map when entering/leaving fullscreen -------- */
  useEffect(() => {
    const id = window.setTimeout(() => mapRef.current?.updateSize(), 60);
    return () => window.clearTimeout(id);
  }, [isFullscreen]);

  /* ------------------------------ stats ------------------------------- */
  const pointCount = shape === "polygon" ? coords.length : point ? 1 : 0;
  const areaHa = useMemo(() => {
    if (plotCoords.length < 3) return 0;
    const poly = new Polygon([[...plotCoords, plotCoords[0]]]);
    const m2 = getArea(poly, { projection: "EPSG:3857" });
    return m2 / 10_000;
  }, [plotCoords]);

  /* ----------------------------- actions ------------------------------ */
  const undo = () => {
    if (!coords.length) return;
    setRedo((r) => [...r, coords[coords.length - 1]]);
    setCoords(coords.slice(0, -1));
  };

  const redoAction = () => {
    if (!redo.length) return;
    setCoords([...coords, redo[redo.length - 1]]);
    setRedo(redo.slice(0, -1));
  };

  const reset = () => {
    setCoords([]);
    setRedo([]);
    setPoint(null);
  };

  const switchShape = (next: Shape) => {
    if (next === shape) return;
    reset();
    setShape(next);
    setMode("add");
  };

  const zoomBy = (delta: number) => {
    const view = mapRef.current?.getView();
    if (!view) return;
    const z = view.getZoom() ?? DEFAULT_ZOOM;
    view.animate({ zoom: z + delta, duration: 200 });
  };

  const flyTo = (lon: number, lat: number, zoom = 15) => {
    mapRef.current
      ?.getView()
      .animate({ center: fromLonLat([lon, lat]), zoom, duration: 600 });
  };

  /** Typed coordinates: a vertex each in polygon mode, the point in point mode. */
  const addLatLong = (e: React.FormEvent) => {
    e.preventDefault();
    const pairs = parseLatLong(latLong);
    if (!pairs) {
      setLatLongError("Use “lat, long” in decimal degrees, e.g. -6.5971, 106.8060 (one pair per line).");
      return;
    }
    if (shape === "point" && pairs.length > 1) {
      setLatLongError("Point mode takes one “lat, long” pair.");
      return;
    }
    setLatLongError("");
    const added = pairs.map(([lat, lon]) => fromLonLat([lon, lat]));
    if (shape === "point") setPoint(added[0]);
    else {
      setCoords((prev) => [...prev, ...added]);
      setRedo([]);
    }
    const [lat, lon] = pairs[pairs.length - 1];
    flyTo(lon, lat, 16);
    setLatLong("");
  };

  const useCurrentLocation = () => {
    if (!navigator.geolocation) return;
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        flyTo(pos.coords.longitude, pos.coords.latitude, 16);
        setLocating(false);
      },
      () => setLocating(false),
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  /* ------------------------ shared tool buttons ----------------------- */
  const tools = (
    <div className="flex flex-col gap-2">
    <div className="flex flex-wrap items-center gap-2">
      {/* Polygon / Point: what is being drawn */}
      <div role="group" aria-label="Plot shape" className="flex rounded-lg border border-slate-200 bg-white p-0.5">
        <button
          type="button"
          onClick={() => switchShape("polygon")}
          aria-pressed={shape === "polygon"}
          className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
            shape === "polygon" ? "bg-navy text-white" : "text-navy"
          }`}
        >
          <Shapes className="h-3.5 w-3.5" aria-hidden="true" />
          Polygon
        </button>
        <button
          type="button"
          onClick={() => switchShape("point")}
          aria-pressed={shape === "point"}
          className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
            shape === "point" ? "bg-navy text-white" : "text-navy"
          }`}
        >
          <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
          Point
        </button>
      </div>

      {/* Grab / Add Point segmented control */}
      <div className="flex rounded-lg border border-slate-200 bg-white p-0.5">
        <button
          type="button"
          onClick={() => setMode("grab")}
          aria-pressed={mode === "grab"}
          className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
            mode === "grab" ? "bg-navy text-white" : "text-navy"
          }`}
        >
          <Hand className="h-3.5 w-3.5" aria-hidden="true" />
          Grab
        </button>
        <button
          type="button"
          onClick={() => setMode("add")}
          aria-pressed={mode === "add"}
          className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
            mode === "add" ? "bg-navy text-white" : "text-navy"
          }`}
        >
          <Frame className="h-3.5 w-3.5" aria-hidden="true" />
          {shape === "point" ? "Place point" : "Add Point"}
        </button>
      </div>

      {shape === "polygon" && (
      <>
      <button
        type="button"
        onClick={undo}
        disabled={!coords.length}
        className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-40"
      >
        <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
        Undo
      </button>
      <button
        type="button"
        onClick={redoAction}
        disabled={!redo.length}
        className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-40"
      >
        <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
        Redo
      </button>
      </>
      )}
      <button
        type="button"
        onClick={reset}
        disabled={shape === "polygon" ? !coords.length : !point}
        className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold text-red-500 hover:bg-red-50 disabled:opacity-40"
      >
        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
        Reset
      </button>

      <button
        type="button"
        onClick={useCurrentLocation}
        className="flex items-center gap-1.5 rounded-lg bg-navy px-3 py-1.5 text-xs font-semibold text-white hover:bg-navy-mid"
      >
        {locating ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        Use current location
      </button>
    </div>

    <div className="flex flex-wrap items-start gap-2">
      <form onSubmit={addLatLong} className="flex min-w-[240px] flex-1 items-start gap-2">
        <label className="sr-only" htmlFor="plot-latlong">Latitude, longitude</label>
        <textarea
          id="plot-latlong"
          rows={1}
          value={latLong}
          onChange={(e) => setLatLong(e.target.value)}
          onKeyDown={(e) => {
            // Enter adds; Shift+Enter starts another line for several pairs.
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder={shape === "point" ? "Lat, Long  e.g. -6.5971, 106.8060" : "Lat, Long  (Shift+Enter for more lines)"}
          className="min-h-[30px] w-full resize-y rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-navy outline-none placeholder:font-sans placeholder:text-slate-400 focus:border-navy"
        />
        <button
          type="submit"
          disabled={!latLong.trim()}
          className="flex flex-none items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-navy hover:bg-slate-50 disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          {shape === "point" ? "Set point" : "Add"}
        </button>
      </form>
      {shape === "point" && (
        <label className="flex items-center gap-2 text-xs font-semibold text-navy">
          Plot area
          <input
            type="number"
            inputMode="decimal"
            min={0.01}
            max={POINT_MAX_HA}
            step={0.01}
            value={pointHa}
            onChange={(e) => setPointHa(e.target.value)}
            aria-invalid={!haOk}
            className="w-20 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-navy outline-none focus:border-navy aria-[invalid=true]:border-red-400"
          />
          ha
        </label>
      )}
    </div>
    {latLongError && <p role="alert" className="m-0 text-xs font-medium text-red-500">{latLongError}</p>}
    {shape === "point" && (
      <p className="m-0 text-xs text-slate-500">
        {haOk
          ? `EUDR allows one point for plots up to ${POINT_MAX_HA} ha. Averos analyses a square of ${haValue} ha centred on the point.`
          : `Enter the plot area: more than 0 and at most ${POINT_MAX_HA} ha.`}
      </p>
    )}
    </div>
  );

  /* ------------------------ in-map overlay bits ----------------------- */
  const basemapToggle = (
    <div className="absolute bottom-3 left-3 z-10 flex overflow-hidden rounded-lg border border-slate-200 bg-white text-xs font-semibold shadow-sm">
      <button
        type="button"
        onClick={() => setBasemap("osm")}
        aria-pressed={basemap === "osm"}
        className={`flex items-center gap-1 px-2.5 py-1.5 ${
          basemap === "osm" ? "bg-navy text-white" : "text-navy"
        }`}
      >
        <Layers className="h-3 w-3" aria-hidden="true" />
        Street
      </button>
      <button
        type="button"
        onClick={() => setBasemap("sat")}
        aria-pressed={basemap === "sat"}
        className={`px-2.5 py-1.5 ${
          basemap === "sat" ? "bg-navy text-white" : "text-navy"
        }`}
      >
        Satellite
      </button>
    </div>
  );

  const zoomControls = (
    <div className="absolute bottom-3 right-3 z-10 flex flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
      <button
        type="button"
        onClick={() => zoomBy(1)}
        aria-label="Zoom in"
        className="flex h-8 w-8 items-center justify-center text-navy hover:bg-slate-100"
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
      </button>
      <span className="h-px w-full bg-slate-200" />
      <button
        type="button"
        onClick={() => zoomBy(-1)}
        aria-label="Zoom out"
        className="flex h-8 w-8 items-center justify-center text-navy hover:bg-slate-100"
      >
        <Minus className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );

  const statsContent = (
    <>
      <div className="flex items-center gap-2">
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-100 text-sky-600">
          <Frame className="h-4 w-4" aria-hidden="true" />
        </span>
        <span className="leading-tight">
          <span className="block text-[11px] text-slate-400">{shape === "point" ? "Point" : "Polygon"}</span>
          <span className="block text-sm font-bold text-navy">
            {shape === "point" ? (point ? "1 location" : "No point yet") : `${pointCount} Point`}
          </span>
        </span>
      </div>
      <div className="flex items-center gap-2">
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-100 text-indigo-600">
          <Layers className="h-4 w-4" aria-hidden="true" />
        </span>
        <span className="leading-tight">
          <span className="block text-[11px] text-slate-400">Total Area</span>
          <span className="block text-sm font-bold text-navy">
            {areaHa.toLocaleString(undefined, { maximumFractionDigits: 2 })} Ha
          </span>
        </span>
      </div>
    </>
  );

  /* ------------------------------ render ------------------------------ */
  return (
    <div className={isFullscreen ? "fixed inset-0 z-[120] flex flex-col bg-white" : "space-y-4"}>
      {/* Inline toolbar (normal flow, above the map) */}
      {!isFullscreen && tools}

      {/* Map box — always present so the OL instance is never remounted */}
      <div
        className={
          isFullscreen
            ? "relative flex-1"
            : "relative h-[420px] w-full overflow-hidden rounded-xl border border-slate-200"
        }
      >
        <div ref={mapElRef} className="absolute inset-0 h-full w-full" />

        {/* Fullscreen floating toolbar (top-left) */}
        {isFullscreen && (
          <div className="absolute left-4 top-4 z-10 max-w-[calc(100%-2rem)] rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
            {tools}
          </div>
        )}

        {/* Top-right: enter / exit fullscreen */}
        <button
          type="button"
          onClick={onToggleFullscreen}
          className="absolute right-4 top-4 z-10 flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-navy shadow-sm hover:bg-slate-50"
        >
          {isFullscreen ? (
            <>
              Exit Fullscreen
              <Minimize2 className="h-4 w-4" aria-hidden="true" />
            </>
          ) : (
            <Maximize2 className="h-4 w-4" aria-hidden="true" />
          )}
          <span className="sr-only">
            {isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          </span>
        </button>

        {basemapToggle}
        {zoomControls}

        {/* Fullscreen floating stats + run card (bottom center) */}
        {isFullscreen && (
          <div className="absolute bottom-6 left-1/2 z-10 flex -translate-x-1/2 items-center gap-6 rounded-xl border border-slate-200 bg-white px-5 py-3 shadow-lg">
            {statsContent}
            <button
              type="button"
              onClick={onRunAnalysis}
              className="flex items-center gap-2 rounded-lg bg-navy px-5 py-2.5 text-sm font-semibold text-white hover:bg-navy-mid"
            >
              Run Analysis
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {/* Inline stats bar (normal flow, below the map) */}
      {!isFullscreen && (
        <div className="flex items-center gap-8 rounded-xl border border-slate-200 px-4 py-3">
          {statsContent}
        </div>
      )}
    </div>
  );
}

/* Style for sketch features: filled polygon, navy edges, white vertex dots. */
function featureStyle(feature: FeatureLike): Style {
  const geom = feature.getGeometry();
  const type = geom?.getType();
  if (type === "Point") {
    return new Style({
      image: new CircleStyle({
        radius: 5,
        fill: new Fill({ color: "#ffffff" }),
        stroke: new Stroke({ color: "#1B3A6B", width: 2 }),
      }),
    });
  }
  return new Style({
    stroke: new Stroke({ color: "#1B3A6B", width: 2 }),
    fill: new Fill({ color: "rgba(52, 214, 133, 0.20)" }),
  });
}

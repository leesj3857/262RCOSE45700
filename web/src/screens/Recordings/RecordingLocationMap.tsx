import { useEffect, useRef, useState } from "react";
import { MapPin, WifiOff } from "lucide-react";
import type { Map as LeafletMap, Marker } from "leaflet";
import type { RecordingLocation } from "@/types/report";
import { dateText, focusStyle, timeText } from "@/lib/recordingPresentation";
import { LOCATION_UNAVAILABLE_TEXT } from "@/lib/recordingLocation";
import { RecordingFold } from "./RecordingChrome";

type Coords = { latitude: number; longitude: number };

type Props = {
  /** 녹음 버튼을 누를 때 받은 기기 위치 */
  location?: RecordingLocation;
  /** 지도에서 직접 고친 위치 */
  pinned?: Coords;
  disabled?: boolean;
  onSave: (latitude: number, longitude: number) => Promise<void>;
};

/** 위치를 받지 못한 녹음을 직접 찍을 때 처음 보여 줄 곳 (서울시청) */
const FALLBACK: Coords = { latitude: 37.5665, longitude: 126.978 };

const same = (a: Coords | null, b: Coords | null) => !!a && !!b && Math.abs(a.latitude - b.latitude) < 1e-7 && Math.abs(a.longitude - b.longitude) < 1e-7;

/**
 * 휴대폰 GPS는 오차가 있어서 지도에서 핀을 옮겨 위치를 고칠 수 있게 한다.
 * 지도는 OpenStreetMap 타일을 Leaflet 으로 그린다. 키가 필요 없고, 지도를 펼칠 때만 불러온다.
 */
export default function RecordingLocationMap({ location, pinned, disabled, onSave }: Props) {
  const original = location?.status === "available" ? { latitude: location.latitude, longitude: location.longitude } : null;
  const saved = pinned ?? original;
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Coords | null>(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const editingRef = useRef(editing);
  useEffect(() => { editingRef.current = editing; }, [editing]);

  // 지도를 펼쳤을 때 한 번 만든다.
  useEffect(() => {
    if (!open || !box.current) return;
    let cancelled = false;
    const start = saved ?? FALLBACK;
    const timer = setTimeout(() => { if (!cancelled) setState(current => current === "loading" ? "failed" : current); }, 10000);
    void Promise.all([import("leaflet"), import("leaflet/dist/leaflet.css")]).then(([L]) => {
      if (cancelled || !box.current) return;
      const map = L.map(box.current, { zoomControl: true, attributionControl: true }).setView([start.latitude, start.longitude], saved ? 17 : 12);
      const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
      tiles.once("load", () => setState("ready"));
      tiles.on("tileerror", () => setState(current => current === "loading" ? "failed" : current));
      // 그림 파일 경로 문제를 피하려고 기본 핀 대신 CSS 로 그린 점을 쓴다.
      const icon = L.divIcon({ className: "", html: '<span class="block size-5 rounded-full border-[3px] border-white bg-danger shadow-[0_1px_6px_rgba(0,0,0,.45)]"></span>', iconSize: [20, 20], iconAnchor: [10, 10] });
      const marker = L.marker([start.latitude, start.longitude], { icon, draggable: false, keyboard: false, opacity: saved ? 1 : 0 }).addTo(map);
      marker.on("dragend", () => { const { lat, lng } = marker.getLatLng(); setDraft({ latitude: lat, longitude: lng }); });
      map.on("click", event => {
        if (!editingRef.current) return;
        marker.setLatLng(event.latlng).setOpacity(1);
        setDraft({ latitude: event.latlng.lat, longitude: event.latlng.lng });
      });
      if (original && location?.status === "available" && location.accuracy > 0) L.circle([original.latitude, original.longitude], { radius: location.accuracy, color: "#9e9e9e", weight: 1, fillOpacity: 0.08, interactive: false }).addTo(map);
      mapRef.current = map; markerRef.current = marker;
      setTimeout(() => map.invalidateSize(), 0);
    }).catch(() => { if (!cancelled) setState("failed"); });
    return () => { cancelled = true; clearTimeout(timer); mapRef.current?.remove(); mapRef.current = null; markerRef.current = null; };
    // 지도는 펼칠 때와 다시 시도할 때만 새로 만든다. 저장 후 위치는 아래 효과에서 옮긴다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, retry]);

  // 편집 모드에서만 핀을 끌 수 있다.
  useEffect(() => {
    const marker = markerRef.current;
    if (!marker) return;
    if (editing) marker.dragging?.enable(); else marker.dragging?.disable();
  }, [editing, state]);

  // 저장된 위치가 바뀌면(저장 후 다시 불러옴) 핀도 옮긴다.
  useEffect(() => {
    if (editing) return;
    setDraft(saved);
    if (saved) markerRef.current?.setLatLng([saved.latitude, saved.longitude]).setOpacity(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved?.latitude, saved?.longitude, editing]);

  function moveMarker(coords: Coords) {
    setDraft(coords);
    markerRef.current?.setLatLng([coords.latitude, coords.longitude]).setOpacity(1);
    mapRef.current?.panTo([coords.latitude, coords.longitude]);
  }

  function cancelEdit() {
    setEditing(false); setError("");
    if (saved) moveMarker(saved); else { setDraft(null); markerRef.current?.setOpacity(0); }
  }

  async function save() {
    if (!draft || busy) return;
    setBusy(true); setError("");
    try { await onSave(draft.latitude, draft.longitude); setEditing(false); }
    catch { setError("위치를 저장하지 못했어요. 다시 시도해 주세요."); }
    finally { setBusy(false); }
  }

  const button = `min-h-11 flex-1 rounded-button px-3 text-[14px] font-bold transition-colors disabled:opacity-40 ${focusStyle}`;
  const shown = editing ? draft : saved;

  return <RecordingFold title="위치" badge={pinned ? "직접 고침" : undefined} onOpen={() => setOpen(true)}>
    <p className="mb-3 flex items-start gap-2 text-[13px] text-ink-sub"><MapPin className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      {original ? "녹음 버튼을 누를 때 받은 휴대폰 위치예요. 휴대폰 GPS는 오차가 있어서, 실제 위치와 다르면 핀을 옮겨 고쳐 주세요."
        : `${location && location.status !== "available" ? LOCATION_UNAVAILABLE_TEXT[location.status] : "이 녹음에는 받은 위치가 없어요."} 지도에서 직접 위치를 찍을 수 있어요.`}
    </p>
    <div className="relative isolate h-64 w-full overflow-hidden rounded-card border border-line bg-surface">
      {open && <div ref={box} key={retry} className="size-full" aria-label="위치 지도" />}
      {open && state === "loading" && <div role="status" className="pointer-events-none absolute inset-0 z-[500] flex items-center justify-center bg-surface text-[13px] text-ink-sub"><span aria-hidden="true" className="mr-2 size-4 animate-spin rounded-full border-2 border-line border-t-ink motion-reduce:animate-none" />지도를 불러오고 있어요…</div>}
      {state === "failed" && <div role="alert" className="absolute inset-0 z-[500] flex flex-col items-center justify-center gap-2 bg-surface px-6 text-center text-[13px] text-ink-sub"><WifiOff className="size-6" aria-hidden="true" /><p>지도를 불러오지 못했어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.</p><button type="button" onClick={() => { setState("loading"); setRetry(value => value + 1); }} className={`min-h-11 rounded-button bg-white px-4 text-[13px] font-bold text-ink shadow-card ${focusStyle}`}>다시 시도</button></div>}
      {editing && state === "ready" && <p className="pointer-events-none absolute top-2 left-1/2 z-[500] -translate-x-1/2 rounded-full bg-ink/85 px-3 py-1 text-[12px] font-bold whitespace-nowrap text-white">핀을 끌거나 지도를 눌러 옮겨 주세요</p>}
    </div>

    {!disabled && state === "ready" && <div className="mt-3 flex gap-2">
      {editing ? <>
        <button type="button" onClick={cancelEdit} disabled={busy} className={`${button} border border-line bg-white text-ink`}>취소</button>
        {original && pinned && <button type="button" onClick={() => moveMarker(original)} disabled={busy} className={`${button} border border-line bg-white text-ink`}>처음 위치로</button>}
        <button type="button" onClick={() => void save()} disabled={busy || !draft || same(draft, saved)} className={`${button} bg-ink text-white`}>{busy ? "저장 중…" : "이 위치로 저장"}</button>
      </> : <button type="button" onClick={() => { setEditing(true); if (!saved) mapRef.current?.getContainer().focus(); }} className={`${button} border border-line bg-white text-ink`}>{saved ? "위치 고치기" : "지도에서 위치 찍기"}</button>}
    </div>}
    {error && <p role="alert" className="mt-2 text-[13px] text-danger-ink">{error}</p>}

    <dl className="mt-4 space-y-1.5 text-[12px] text-ink-sub">
      {shown && <div className="flex flex-wrap gap-x-2"><dt>{editing ? "새 좌표" : pinned ? "고친 좌표" : "좌표"}</dt><dd className="tabular-nums">{shown.latitude.toFixed(6)}, {shown.longitude.toFixed(6)}</dd></div>}
      {pinned && original && !editing && <div className="flex flex-wrap gap-x-2"><dt>처음 받은 좌표</dt><dd className="tabular-nums">{original.latitude.toFixed(6)}, {original.longitude.toFixed(6)}</dd></div>}
      {location?.status === "available" && <div className="flex flex-wrap gap-x-2"><dt>GPS 정확도</dt><dd>약 {Math.round(location.accuracy).toLocaleString("ko-KR")}m (지도의 회색 원)</dd></div>}
      {location?.status === "available" && !Number.isNaN(new Date(location.capturedAt).getTime()) && <div className="flex flex-wrap gap-x-2"><dt>위치 확인</dt><dd>{dateText(location.capturedAt)} {timeText(location.capturedAt)}</dd></div>}
    </dl>
    <p className="mt-2 text-[12px] text-ink-sub">지도를 보여 주려고 이 좌표를 OpenStreetMap에 보내요.</p>
  </RecordingFold>;
}

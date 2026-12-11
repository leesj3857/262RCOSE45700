import { useEffect, useRef, useState, type ReactNode } from "react";
import Login from "@/screens/Login/Login";
import Standby from "@/screens/Standby/Standby";
import Record, { type FinishReason } from "@/screens/Record/Record";
// import Review from "@/screens/Review/Review";
import ConfirmSheet from "@/components/ConfirmSheet";
import StateView from "@/components/StateView";
import PageTransition from "@/components/PageTransition";
import { endSession, getSessions, saveRecording, startSession, uploadOutcome } from "@/lib/recordingStore";
import useRecordingData from "@/lib/useRecordingData";
import useRecordingRoute, { navigateRecordings, navigateStandby } from "@/lib/useRecordingRoute";
import RecordingList from "@/screens/Recordings/RecordingList";
import { filteredRecordings, INITIAL_LIST_OPTIONS, type ListOptions } from "@/lib/recordingList";
import RecordingDetail from "@/screens/Recordings/RecordingDetail";
import { RecordingFrame, RecordingHeader } from "@/screens/Recordings/RecordingChrome";
import type { AudioClip, PendingRecording, RecordingLocation, RecordingStartTrigger, Supervisor } from "@/types/report";

/** 서버로 보내는 중이거나(sending) 보내지 못한(failed) 녹음 */
type UploadItem = { id: string; status: "sending" | "failed"; recording: PendingRecording; location?: Promise<RecordingLocation> };
import { captureRecordingLocation } from "@/lib/recordingLocation";
import { resolveSupervisor, useSessionProfiles } from "@/lib/sessionProfiles";
import Settings from "@/screens/Settings/Settings";
import { requestDrivePermissions, type DrivePermissions } from "@/lib/drivePermissions";
import { logoutSession, onSessionExpired, refreshAccessToken } from "@/lib/api";

type Screen = "login" | "standby" | "record" | "addRecord" | "review";

/** 로그인 → 대기 → 녹음 → 보관 → 대기. 기존 검토 흐름은 보존한다. */
export default function App() {
  const [screen, setScreen] = useState<Screen>("login");
  // 로그인한 감독관. 새로고침하면 로그인 유지 쿠키로 다시 불러온다(booting).
  const [supervisor, setSupervisor] = useState<Supervisor | null>(null);
  const [booting, setBooting] = useState(true);
  const [loginNotice, setLoginNotice] = useState("");
  const profiles = useSessionProfiles();
  const profile = supervisor ? resolveSupervisor(supervisor, profiles) : null;
  const supervisorId = supervisor?.id ?? null;
  const data = useRecordingData(supervisorId);
  const route = useRecordingRoute();
  const [listOptions, setListOptions] = useState<ListOptions>(INITIAL_LIST_OPTIONS);
  const [sessionAction, setSessionAction] = useState<"start" | "end" | null>(null);
  const actionLock = useRef(false);
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmEnd, setConfirmEnd] = useState<"end" | "switch" | null>(null);
  // 서버로 보내는 중이거나 보내지 못한 녹음. 업로드를 기다리지 않고 바로 대기 화면으로 돌아가 다음 녹음을 할 수 있게 한다.
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const startedAt = useRef("");
  // 녹음 시작 방식. 현재는 직접 녹음 버튼만 있다. 차량 수동 개입 자동 시작은 연동하지 않는다.
  const startTriggerRef = useRef<RecordingStartTrigger>("button");
  const locationRequest = useRef<{ controller: AbortController; result: Promise<RecordingLocation> } | null>(null);
  const [audioClips, setAudioClips] = useState<AudioClip[]>([]);
  const [drivePermissions, setDrivePermissions] = useState<DrivePermissions | null>(null);
  const permissionRequest = useRef<AbortController | null>(null);

  useEffect(() => () => { locationRequest.current?.controller.abort(); permissionRequest.current?.abort(); }, []);

  // 새로고침해도 로그인을 유지한다. 서버의 로그인 유지 쿠키로 access token 을 다시 받는다.
  useEffect(() => {
    const controller = new AbortController();
    void refreshAccessToken(controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (result) { setSupervisor({ id: result.user.id, name: result.user.display_name, photoUrl: null }); setScreen("standby"); }
      setBooting(false);
    });
    return () => controller.abort();
  }, []);

  // 로그인 유지가 끊기면(재발급 실패) 로그인 화면으로 보낸다.
  useEffect(() => onSessionExpired(() => {
    clearDrivePermissions();
    setSupervisor(null); setScreen("login"); navigateStandby();
    setLoginNotice("로그인이 만료됐어요. 다시 로그인해 주세요.");
  }), []);

  function checkDrivePermissions() {
    permissionRequest.current?.abort();
    const controller = new AbortController();
    permissionRequest.current = controller;
    setDrivePermissions({ microphone: "checking", location: "checking" });
    void requestDrivePermissions(controller.signal, (kind, status) => {
      setDrivePermissions(current => !controller.signal.aborted && current ? { ...current, [kind]: status } : current);
    });
  }

  function clearDrivePermissions() {
    permissionRequest.current?.abort();
    permissionRequest.current = null;
    setDrivePermissions(null);
  }

  function cancelRecording() {
    locationRequest.current?.controller.abort();
    locationRequest.current = null;
    setScreen("standby");
  }

  function beginRecording() {
    if (!activeSession || sessionAction || data.loading || data.error || drivePermissions?.microphone === "checking" || drivePermissions?.location === "checking") return;
    locationRequest.current?.controller.abort();
    const controller = new AbortController();
    startedAt.current = new Date().toISOString();
    startTriggerRef.current = "button";
    locationRequest.current = { controller, result: captureRecordingLocation(controller.signal) };
    setNotice(""); navigateStandby(); setScreen("record");
  }

  const currentSession = data.sessions.find(session => !session.endedAt) ?? data.sessions[0];
  const activeSession = currentSession && !currentSession.endedAt ? currentSession : undefined;
  const recordingCount = currentSession ? data.recordings.filter(record => record.sessionId === currentSession.id).length : 0;

  async function changeSession(action: "start" | "end", logout = false) {
    if (supervisorId === null || actionLock.current) return;
    if (action === "end" && uploadsBlockEnd()) return;
    actionLock.current = true;
    setSessionAction(action); setActionError(""); setNotice("");
    try {
      if (action === "start") { checkDrivePermissions(); await startSession(); }
      else if (activeSession) { await endSession(activeSession.id); clearDrivePermissions(); }
      await data.reload();
      if (logout) logoutSupervisor();
      else setNotice(action === "start" ? "운행을 시작했어요. 안전한 상황에서 녹음해 주세요." : "운행을 종료했어요.");
    } catch { if (action === "start") clearDrivePermissions(); setActionError(`운행을 ${action === "start" ? "시작" : "종료"}하지 못했어요. 다시 시도해 주세요.`); }
    finally { actionLock.current = false; setSessionAction(null); }
  }

  /** 녹음은 진행 중인 운행에만 올릴 수 있어서, 보내는 중이거나 보내지 못한 녹음이 있으면 운행을 끝내지 않는다. */
  function uploadsBlockEnd() {
    if (!uploads.length) return false;
    setActionError(uploads.some(item => item.status === "failed") ? "보내지 못한 녹음이 있어요. 먼저 다시 보내기를 눌러 주세요." : "녹음을 서버로 보내는 중이에요. 끝난 뒤 운행을 종료해 주세요.");
    return true;
  }

  function logoutSupervisor() {
    void logoutSession().finally(() => {
      clearDrivePermissions();
      clearClips(); setSupervisor(null); setNotice(""); setActionError(""); setScreen("login");
      setListOptions(INITIAL_LIST_OPTIONS); navigateStandby();
    });
  }

  async function loginSupervisor(selected: Supervisor, signal: AbortSignal) {
    // 종료 순간에는 브라우저가 비동기 보관을 중단할 수 있어, 로그인 완료 전에 남은 이전 운행도 종료한다.
    const sessions = await getSessions(signal);
    for (const session of sessions) {
      if (signal.aborted) return;
      if (!session.endedAt) await endSession(session.id);
    }
    if (signal.aborted) return;
    clearDrivePermissions();
    setLoginNotice("");
    setSupervisor(selected); setNotice(""); setActionError(""); setScreen("standby");
  }

  // 해시 주소를 사용하는 목록·상세·설정 이동이나 탭 전환은 종료가 아니다.
  // beforeunload는 사용자가 이동을 취소할 수도 있으므로 실제 이탈인 pagehide에서만 종료를 시도한다.
  // 매 렌더마다 최신 회차·감독관 변경 처리로 교체하고, effect 정리 자체에서는 운행을 종료하지 않는다.
  useEffect(() => {
    if (!activeSession || supervisorId === null) return;
    const onPageHide = () => { void endSession(activeSession.id, true).catch(() => { /* 다음 로그인에서 종료를 재시도한다. */ }); };
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) logoutSupervisor(); };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
  });

  function changeSupervisor() {
    if (actionLock.current || uploadsBlockEnd()) return;
    if (activeSession) {
      setConfirmEnd("switch");
    } else logoutSupervisor();
  }

  // 보내는 중이거나 보내지 못한 녹음이 있으면 화면을 닫기 전에 한 번 묻는다. 닫으면 녹음이 사라진다.
  useEffect(() => {
    if (!uploads.length) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploads.length]);

  function clearClips() {
    audioClips.forEach((c) => URL.revokeObjectURL(c.url));
    setAudioClips([]);
  }

  function handleFinish(blob: Blob, durationSec: number, reason: FinishReason, heardSpeech: boolean | null) {
    if (supervisorId === null || !activeSession) return;
    const location = locationRequest.current?.result;
    locationRequest.current = null;
    // 말소리가 없던 녹음(무음, 주변 소음만 있던 녹음)은 올리지 않는다. 목소리 감지를 못 쓰는 기기(null)는 그대로 올린다.
    if (heardSpeech === false) {
      setNotice("말소리가 들리지 않아 녹음을 저장하지 않았어요. 이슈가 있었다면 다시 녹음해 주세요.");
      setScreen("standby");
      return;
    }
    const item: UploadItem = {
      id: crypto.randomUUID(), status: "sending", location,
      recording: { supervisorId, audio: blob, recordedAt: startedAt.current || new Date().toISOString(), durationSec, sessionId: activeSession.id, startTrigger: startTriggerRef.current },
    };
    setUploads(current => [...current, item]);
    const ended = reason === "silence" ? "목소리가 멈춰 녹음을 마쳤어요." : reason === "voice" ? "‘종료’를 알아듣고 녹음을 마쳤어요." : "녹음을 마쳤어요.";
    setNotice(ended);
    setScreen("standby");
    void sendUpload(item);
  }

  /**
   * 녹음을 서버에 올린다. 화면은 기다리지 않는다.
   * 실패하면 원본을 목록에 남겨 대기 화면에서 다시 보낼 수 있게 한다.
   */
  async function sendUpload(item: UploadItem) {
    setUploads(current => current.map(entry => entry.id === item.id ? { ...entry, status: "sending" } : entry));
    try {
      if (!item.recording.audio.size) throw new Error("빈 녹음");
      // 위치는 녹음 시작 때 요청해 둔 것을 기다린다. 재시도 때도 처음 받은 위치를 그대로 쓴다.
      const location = item.recording.location ?? await item.location?.catch(() => undefined);
      const recording = { ...item.recording, ...(location ? { location } : {}) };
      item = { ...item, recording };
      const saved = item;
      setUploads(current => current.map(entry => entry.id === saved.id ? saved : entry));
      const result = await saveRecording(recording);
      setUploads(current => current.filter(entry => entry.id !== item.id));
      void data.reload();
      const outcome = uploadOutcome(result);
      if (outcome === "trashed") setNotice("방금 녹음은 취소 요청으로 알아듣고 휴지통에 넣었어요. 목록의 휴지통에서 복구할 수 있어요.");
      else if (outcome === "review") setNotice("방금 녹음이 취소 요청인지 애매해서 목록에 표시해 두었어요.");
      else if (outcome === "error") setNotice("녹음은 보관했지만 자동 정리 일부가 실패했어요. 목록에서 확인해 주세요.");
      else setNotice("녹음을 보관했어요. 목록에서 정리 결과를 볼 수 있어요.");
    } catch {
      setUploads(current => current.map(entry => entry.id === item.id ? { ...entry, status: "failed" } : entry));
    }
  }

  function retryUploads() {
    uploads.filter(item => item.status === "failed").forEach(item => void sendUpload(item));
  }

  //추가녹음 화면용 함수 (추가녹음 화면 현재 미사용)
  /*
  function handleAddFinish(blob: Blob, durationSec: number) {

    console.log("추가녹음 형식:", blob.type, "크기:", blob.size);
    setAudioClips((prev) => [
      ...prev,
      { url: URL.createObjectURL(blob), label: `추가 녹음 ${prev.length}`, durationSec },
    ]);
    setScreen("review");
  }
    */

  //녹음 결과 화면용 함수 (녹음 결과 화면 현재 미사용)
  /*
  function handleSave() {
     setScreen("standby");
  }

  function handleDeleteAndBack() {
    clearClips();
    setScreen("standby");
  }

  */

  const page = (key: string, depth: number, node: ReactNode, order = 0) => <PageTransition pageKey={key} depth={depth} order={order}>{node}</PageTransition>;

  if (booting) {
    return page("boot", 0, <main className="app-frame mx-auto flex min-h-dvh w-full max-w-[430px] items-center justify-center bg-ink"><span role="status" aria-label="로그인 정보를 확인하고 있어요" className="size-10 animate-spin rounded-full border-[4px] border-white/20 border-t-kakao motion-reduce:animate-none" /></main>);
  }

  if (screen === "login" || supervisorId === null || !profile) {
    return page("login", 0, <Login onLogin={loginSupervisor} notice={loginNotice} />);
  }

  if (screen === "record") {
    return page("record", 2, <Record onFinish={handleFinish} onCancel={cancelRecording} />);
  }

  //추가녹음 화면 (미사용)
  /*
  if (screen === "addRecord") {
    return <Record onFinish={handleAddFinish} onCancel={() => setScreen("review")} />;
  }
    */


  //녹음 결과 화면 (미사용)
  /*
  if (screen === "review") {
    return (
      <Review
        audioClips={audioClips}
        onBack={handleDeleteAndBack}
        onAdd={() => setScreen("addRecord")}
        onSave={handleSave}
      />
    );
  }
    */

  if (route.page === "settings") return page("settings", 2, <Settings profile={profile} onBack={navigateStandby} onNameChange={name => setSupervisor(current => current ? { ...current, name } : current)} onLoggedOut={logoutSupervisor} />);

  if (route.page === "list") {
    return page("list", 2, <RecordingList supervisorName={profile.name} recordings={data.recordings} sessions={data.sessions} currentSession={currentSession} options={listOptions} onOptions={setListOptions} onOpen={navigateRecordings} onBack={navigateStandby} loading={data.loading} error={data.error} onRetry={() => void data.reload()} />);
  }

  if (route.page === "detail") {
    const record = data.recordings.find(item => item.id === route.id);
    if (data.error || (!record && data.loading)) return page(`detail:${route.id}`, 3, <RecordingFrame><RecordingHeader title="녹음 상세" backLabel="뒤로가기" onBack={() => navigateRecordings()} /><div className="p-5">{data.error ? <StateView kind="error" message="녹음을 불러오지 못했어요. 다시 시도해 주세요." onRetry={() => void data.reload()} /> : <StateView kind="loading" message="녹음을 불러오는 중이에요…" />}</div></RecordingFrame>);
    if (!record) return page(`detail:${route.id}`, 3, <RecordingFrame><RecordingHeader title="녹음 상세" backLabel="뒤로가기" onBack={() => navigateRecordings()} /><div className="p-5"><StateView kind="empty" title="녹음을 찾을 수 없어요" message="이 감독관의 녹음 목록에 없는 녹음이에요." /></div></RecordingFrame>);
    const filtered = filteredRecordings(data.recordings, currentSession, listOptions);
    const siblings = filtered.some(item => item.id === record.id) ? filtered : data.recordings;
    const index = siblings.findIndex(item => item.id === record.id);
    return page(`detail:${record.id}`, 3, <RecordingDetail key={record.id} supervisorName={profile.name} recording={record} session={data.sessions.find(session => session.id === record.sessionId)} position={index + 1} total={siblings.length} previousId={siblings[index - 1]?.id} nextId={siblings[index + 1]?.id} onOpen={navigateRecordings} onBack={() => navigateRecordings()} onSaved={() => void data.reload()} />, index);
  }

  return page("standby", 1, <>
    <Standby
      permissions={drivePermissions}
      profile={profile}
      recordingCount={recordingCount}
      session={currentSession}
      loadState={data.loading ? "loading" : data.error ? "error" : "ready"}
      actionState={sessionAction ? "busy" : "idle"}
      actionError={actionError}
      notice={notice}
      uploads={{ sending: uploads.filter(item => item.status === "sending").length, failed: uploads.filter(item => item.status === "failed").length }}
      onRetryUploads={retryUploads}
      onStart={beginRecording}
      onStartSession={() => void changeSession("start")}
      onEndSession={() => { if (!uploadsBlockEnd()) setConfirmEnd("end"); }}
      onOpenRecordings={() => { setListOptions(INITIAL_LIST_OPTIONS); navigateRecordings(); }}
      onRetry={() => void data.reload()}
      onChangeSupervisor={changeSupervisor}
    />
    {confirmEnd && <ConfirmSheet title={confirmEnd === "switch" ? "운행을 종료하고 감독관을 바꿀까요?" : "이번 운행을 종료할까요?"} message="보관한 녹음은 그대로 남아요." confirmLabel={confirmEnd === "switch" ? "종료하고 바꾸기" : "운행 종료"} onCancel={() => setConfirmEnd(null)} onConfirm={() => { const mode = confirmEnd; setConfirmEnd(null); void (mode === "switch" ? changeSession("end", true) : changeSession("end")); }} />}
  </>);
}

'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL } from '@ffmpeg/util';

type VideoStatus = { status: string; progress: number; url: string | null; error: string | null };
type HistoryItem = { id: string; prompt: string; url: string; createdAt: number; expiresAt: number; seconds: number; aspectRatio: string };
const HISTORY_KEY = 'kryptex-video-history-v1';
const HISTORY_TTL = 3 * 24 * 60 * 60 * 1000;
type FFmpegLike = {
  load: (options: { coreURL: string; wasmURL: string; classWorkerURL?: string }) => Promise<void>;
  writeFile: (name: string, data: Uint8Array) => Promise<void>;
  readFile: (name: string) => Promise<Uint8Array>;
  exec: (args: string[]) => Promise<number>;
  on: (event: string, callback: (data: any) => void) => void;
  deleteFile: (name: string) => Promise<void>;
};

const proxyUrl = (url: string) => '/api/video/download?url=' + encodeURIComponent(url);

export default function VideoStudio() {
  const [prompt, setPrompt] = useState('');
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [seconds, setSeconds] = useState(5);
  const [aspectRatio, setAspectRatio] = useState('9:16');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState('');
  const [error, setError] = useState('');
  const [videoUrl, setVideoUrl] = useState('');
  const [startAt, setStartAt] = useState(0);
  const [endAt, setEndAt] = useState(5);
  const [editBusy, setEditBusy] = useState(false);
  const [editProgress, setEditProgress] = useState('');
  const [editedUrl, setEditedUrl] = useState('');
  const [editorError, setEditorError] = useState('');
  const [duration, setDuration] = useState(0);
  const [ffmpegReady, setFfmpegReady] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadPreview, setUploadPreview] = useState('');
  const [uploadDuration, setUploadDuration] = useState(0);
  const [uploadPreviewError, setUploadPreviewError] = useState('');
  const [aiEditPrompt, setAiEditPrompt] = useState('Make this video engaging: remove unnecessary beginning/end and keep the best continuous section.');
  const [uploadEditBusy, setUploadEditBusy] = useState(false);
  const [uploadEditStatus, setUploadEditStatus] = useState('');
  const [uploadEditError, setUploadEditError] = useState('');
  const [uploadEditedUrl, setUploadEditedUrl] = useState('');
  const ffmpegRef = useRef<FFmpegLike | null>(null);
  const previewUrlRef = useRef('');

  const videoDownloadUrl = useMemo(() => videoUrl ? proxyUrl(videoUrl) : '', [videoUrl]);


  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]') as HistoryItem[];
      const valid = saved.filter((item) => item && typeof item.url === 'string' && Number(item.expiresAt) > Date.now());
      setHistory(valid);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(valid));
    } catch { localStorage.removeItem(HISTORY_KEY); }
  }, []);

  useEffect(() => () => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
  }, []);

  function saveToHistory(url: string) {
    const now = Date.now();
    const item: HistoryItem = { id: String(now) + '-' + Math.random().toString(36).slice(2, 8), prompt: prompt.trim(), url, createdAt: now, expiresAt: now + HISTORY_TTL, seconds, aspectRatio };
    setHistory((current) => {
      const next = [item, ...current.filter((entry) => entry.url !== url)].filter((entry) => entry.expiresAt > now);
      try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
  }

  function removeHistoryItem(id: string) {
    setHistory((current) => { const next = current.filter((item) => item.id !== id); localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); return next; });
  }

  function restoreHistoryItem(item: HistoryItem) {
    setVideoUrl(item.url); setPrompt(item.prompt); setSeconds(item.seconds); setAspectRatio(item.aspectRatio); setProgress(100); setStatusText('Saved video history se open ki gayi.'); setHistoryOpen(false);
  }

  async function generateVideo() {
    if (prompt.trim().length < 8) { setError('Kam se kam 8 characters ka detailed prompt likho.'); return; }
    setBusy(true); setError(''); setVideoUrl(''); setEditedUrl(''); setProgress(0); setStatusText('AI video job start ho rahi hai…');
    try {
      const response = await fetch('/api/video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: prompt.trim(), seconds, aspectRatio })
      });
      const created = await response.json();
      if (!response.ok) throw new Error(created.error || 'Video generation start nahi ho payi.');
      setStatusText('Request queue mein hai. Video generate hone ka wait karo…');
      for (let attempt = 0; attempt < 120; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        const poll = await fetch('/api/video/status?videoId=' + encodeURIComponent(created.videoId), { cache: 'no-store' });
        const data = await poll.json() as VideoStatus;
        if (!poll.ok) throw new Error(data.error || 'Video status check nahi ho paya.');
        setProgress(Math.max(0, Math.min(100, Number(data.progress) || 0)));
        setStatusText(data.status === 'queued' ? 'Video queue mein hai…' : 'Video generate ho rahi hai…');
        if (data.status === 'completed' && data.url) {
          setVideoUrl(data.url); setEndAt(seconds); setProgress(100); setStatusText('Video ready hai. Preview ya download karo.'); saveToHistory(data.url); return;
        }
        if (['failed', 'error', 'cancelled'].includes(data.status)) throw new Error(data.error || 'Video generation fail ho gayi.');
      }
      setStatusText('Video job abhi process ho sakti hai. Kuch der baad dobara try karo.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Video request complete nahi ho payi.');
      setStatusText('');
    } finally { setBusy(false); }
  }

  async function loadEditor() {
    if (ffmpegRef.current) { setFfmpegReady(true); return ffmpegRef.current; }
    setEditBusy(true); setEditorError(''); setEditProgress('Video editor engine download ho raha hai…');
    try {
      const ffmpeg: FFmpegLike = new FFmpeg() as unknown as FFmpegLike;
      ffmpeg.on('progress', (event: any) => {
        const percent = Math.round((Number(event?.progress) || 0) * 100);
        setEditProgress('Editing… ' + percent + '%');
      });
      const coreJs = await toBlobURL('https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd/ffmpeg-core.js', 'text/javascript');
      const coreWasm = await toBlobURL('https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd/ffmpeg-core.wasm', 'application/wasm');
      await ffmpeg.load({ coreURL: coreJs, wasmURL: coreWasm, classWorkerURL: new URL('/ffmpeg/worker.js', window.location.origin).href });
      ffmpegRef.current = ffmpeg;
      setFfmpegReady(true);
      setEditProgress('Editor ready hai.');
      return ffmpeg;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || 'Unknown browser error');
      setEditorError('Browser editor load nahi hua: ' + message + '. Internet connection check karke page reload karo; original video safe hai.');
      setEditProgress('');
      return null;
    } finally { setEditBusy(false); }
  }

  function chooseUpload(file?: File) {
    if (!file) return;
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const knownVideo = file.type.startsWith('video/') || ['mp4','m4v','mov','webm','mkv','3gp','3g2','avi','mpeg','mpg'].includes(ext);
    if (!knownVideo) { setUploadEditError('Video file select karo (MP4, MOV, WEBM ya 3GP).'); return; }
    if (file.size > 120 * 1024 * 1024) { setUploadEditError('Phone browser par 120 MB tak ki video choose karo.'); return; }
    if (uploadPreview) URL.revokeObjectURL(uploadPreview);
    if (uploadEditedUrl) URL.revokeObjectURL(uploadEditedUrl);
    setUploadFile(file); setUploadPreview(URL.createObjectURL(file)); setUploadDuration(0);
    setUploadPreviewError(''); setUploadEditedUrl(''); setUploadEditError(''); setUploadEditStatus('');
  }

  async function convertUploadForPreview() {
    if (!uploadFile) return;
    setUploadEditBusy(true); setUploadPreviewError(''); setUploadEditError('');
    setUploadEditStatus('Phone-compatible MP4 ban rahi hai. File size ke hisaab se waqt lag sakta hai…');
    try {
      const ffmpeg = await loadEditor();
      if (!ffmpeg) throw new Error('Video conversion engine load nahi hua. Internet check karke retry karo.');
      const inputName = 'kryptex-preview-input.' + (uploadFile.name.split('.').pop()?.toLowerCase() || 'mp4');
      const outputName = 'kryptex-preview.mp4';
      await ffmpeg.writeFile(inputName, new Uint8Array(await uploadFile.arrayBuffer()));
      let code = await ffmpeg.exec(['-i', inputName, '-map', '0:v:0', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', outputName]);
      if (code !== 0) {
        try { await ffmpeg.deleteFile(outputName); } catch {}
        code = await ffmpeg.exec(['-i', inputName, '-map', '0:v:0', '-an', '-c:v', 'mpeg4', '-q:v', '6', outputName]);
      }
      if (code !== 0) throw new Error('Is video format ko browser-compatible MP4 mein convert nahi kiya ja saka.');
      const bytes = await ffmpeg.readFile(outputName);
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const convertedUrl = URL.createObjectURL(new Blob([buffer], { type: 'video/mp4' }));
      if (uploadPreview) URL.revokeObjectURL(uploadPreview);
      setUploadPreview(convertedUrl); setUploadDuration(0);
      setUploadEditStatus('Compatible MP4 ready. Preview load ho raha hai…');
      try { await ffmpeg.deleteFile(inputName); await ffmpeg.deleteFile(outputName); } catch {}
    } catch (err) {
      setUploadEditError(err instanceof Error ? err.message : 'Video conversion fail ho gayi.');
      setUploadEditStatus('');
    } finally { setUploadEditBusy(false); }
  }

  async function aiEditUploadedVideo() {
    if (!uploadFile || !uploadDuration || !aiEditPrompt.trim()) return;
    setUploadEditBusy(true); setUploadEditError(''); setUploadEditStatus('AI tumhari editing instructions samajh raha hai…');
    try {
      const planResponse = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [
        { role: 'system', content: 'You are a video editing planner. You cannot view the video itself. Based only on duration and user instructions, return ONLY valid JSON: {"start": number, "end": number, "notes": string}. Choose a safe continuous trim range within the supplied duration. Keep at least 1 second. If user asks for effects, captions, music or visual changes, explain in notes that this browser editor currently exports a clean trim only; do not pretend those effects were applied.' },
        { role: 'user', content: `Video duration: ${uploadDuration.toFixed(2)} seconds. Editing request: ${aiEditPrompt}. Return start/end timestamps.` }
      ] }) });
      const planData = await planResponse.json();
      if (!planResponse.ok) throw new Error(planData.error || 'AI edit plan nahi bana paya.');
      const raw = String(planData.reply || '').replace(/```json|```/g, '').trim();
      const plan = JSON.parse(raw);
      const start = Math.max(0, Math.min(Number(plan.start) || 0, uploadDuration - 1));
      const end = Math.max(start + 1, Math.min(Number(plan.end) || uploadDuration, uploadDuration));
      if (!Number.isFinite(end) || end <= start) throw new Error('AI ne valid edit range nahi di.');
      setUploadEditStatus(`AI plan: ${start.toFixed(1)}s se ${end.toFixed(1)}s tak. Video export ho rahi hai… ${String(plan.notes || '')}`);
      const ffmpeg = await loadEditor();
      if (!ffmpeg) throw new Error('Browser video editor load nahi hua.');
      await ffmpeg.writeFile('upload-source.mp4', new Uint8Array(await uploadFile.arrayBuffer()));
      const exitCode = await ffmpeg.exec(['-ss', String(start), '-i', 'upload-source.mp4', '-t', String(end - start), '-c', 'copy', '-movflags', '+faststart', 'upload-edited.mp4']);
      if (exitCode !== 0) throw new Error('Video export complete nahi hua.');
      const output = await ffmpeg.readFile('upload-edited.mp4');
      const buffer = output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength) as ArrayBuffer;
      const resultUrl = URL.createObjectURL(new Blob([buffer], { type: 'video/mp4' }));
      if (uploadEditedUrl) URL.revokeObjectURL(uploadEditedUrl);
      setUploadEditedUrl(resultUrl);
      setUploadEditStatus(`Edited video ready! ${String(plan.notes || 'AI-selected section exported.')}`);
      try { await ffmpeg.deleteFile('upload-source.mp4'); await ffmpeg.deleteFile('upload-edited.mp4'); } catch {}
    } catch (err) {
      setUploadEditError(err instanceof Error ? err.message : 'AI video edit nahi ho payi.');
      setUploadEditStatus('');
    } finally { setUploadEditBusy(false); }
  }

  async function exportTrim() {
    if (!videoUrl || duration <= 0) return;
    const start = Math.max(0, Math.min(startAt, duration - 0.5));
    const end = Math.max(start + 0.5, Math.min(endAt, duration));
    if (end <= start) { setEditorError('End time, start time se bada hona chahiye.'); return; }
    setEditBusy(true); setEditorError(''); setEditedUrl(''); setEditProgress('Editor prepare ho raha hai…');
    try {
      const ffmpeg = await loadEditor();
      if (!ffmpeg) return;
      setEditProgress('Video download ho rahi hai…');
      const response = await fetch(videoDownloadUrl);
      if (!response.ok) throw new Error('Video file fetch nahi ho payi. Original download link try karo.');
      const blob = await response.blob();
      if (blob.size > 120 * 1024 * 1024) throw new Error('Phone browser par editing ke liye file 120 MB se chhoti honi chahiye.');
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await ffmpeg.writeFile('source.mp4', bytes);
      setEditProgress('Selected part export ho raha hai…');
      const exitCode = await ffmpeg.exec(['-ss', String(start), '-i', 'source.mp4', '-t', String(end - start), '-c', 'copy', '-movflags', '+faststart', 'edited.mp4']);
      if (exitCode !== 0) throw new Error('FFmpeg export complete nahi hua.');
      const output = await ffmpeg.readFile('edited.mp4');
      const outputBuffer = output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength) as ArrayBuffer;
      const objectUrl = URL.createObjectURL(new Blob([outputBuffer], { type: 'video/mp4' }));
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = objectUrl;
      setEditedUrl(objectUrl);
      setEditProgress('Edited video ready hai. Download button dabao.');
      try { await ffmpeg.deleteFile('source.mp4'); await ffmpeg.deleteFile('edited.mp4'); } catch {}
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Video edit nahi ho payi.');
      setEditProgress('');
    } finally { setEditBusy(false); }
  }

  return (
    <main className="video-studio-page">
      {historyOpen && <><button className="history-scrim" aria-label="Close history" onClick={() => setHistoryOpen(false)} /><aside className="history-drawer" aria-label="Video generation history"><div className="history-drawer-head"><div><span className="eyebrow">YOUR LIBRARY</span><h2>Video history</h2><p>History entries 3 din baad is device se automatically remove ho jayengi.</p></div><button type="button" className="history-close" onClick={() => setHistoryOpen(false)} aria-label="Close">×</button></div><div className="history-list">{history.length ? history.map((item) => <article className="history-item" key={item.id}><button type="button" className="history-item-main" onClick={() => restoreHistoryItem(item)}><span className="history-thumb">▶</span><span className="history-item-copy"><b>{item.prompt || 'AI generated video'}</b><small>{new Date(item.createdAt).toLocaleString()} · {item.seconds}s · {item.aspectRatio}</small><em>History expires after 3 days</em></span></button><button type="button" className="history-remove" onClick={() => removeHistoryItem(item.id)} aria-label="Remove from history">×</button></article>) : <div className="history-empty"><span>▤</span><b>No videos yet</b><small>Generated videos yahan automatically save honge.</small></div>}</div><div className="history-drawer-foot">History is saved in this browser. Provider-hosted video files follow the provider’s own retention policy.</div></aside></>}
      <section className="video-studio-shell">
        <div className="studio-heading">
          <div><div className="eyebrow">AI VIDEO · CREATOR WORKSPACE</div><h1>Video <span className="gradient-text">Studio.</span></h1><p>AI se video generate karo ya apni video upload karke AI-assisted edit aur export karo.</p></div>
          <div className="studio-heading-actions"><button type="button" className="studio-history-trigger" onClick={() => setHistoryOpen(true)} aria-label="Open video history"><span className="hamburger-lines"><i/><i/><i/></span><span>History</span><b>{history.length}</b></button><Link href="/#tools" className="studio-back">← All tools</Link></div>
        </div>

        
        <div className="studio-grid">
          <section className="studio-card">
            <div className="studio-card-title"><span className="studio-step">01</span><div><h2>Create video</h2><p>Apna scene aur output format set karo.</p></div></div>
            <label className="field-label" htmlFor="agnes-prompt">VIDEO PROMPT</label>
            <textarea id="agnes-prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void generateVideo(); } }} maxLength={2500} placeholder="Example: Cinematic vertical shot of a futuristic electric car driving through a neon-lit city at night, realistic camera movement, detailed reflections…" />
            <div className="studio-fields">
              <label><span className="field-label">DURATION</span><select value={seconds} onChange={(event) => setSeconds(Number(event.target.value))}><option value={5}>5 seconds</option><option value={8}>8 seconds</option><option value={10}>10 seconds</option><option value={12}>12 seconds</option></select></label>
              <label><span className="field-label">ASPECT RATIO</span><select value={aspectRatio} onChange={(event) => setAspectRatio(event.target.value)}><option value="9:16">9:16 · Shorts</option><option value="16:9">16:9 · YouTube</option><option value="1:1">1:1 · Square</option></select></label>
            </div>
            <div className="studio-actions"><span>{prompt.length}/2500 · Ctrl + Enter to generate</span><button className="button-primary" type="button" disabled={busy} onClick={() => void generateVideo()}>{busy ? <><i className="spinner" /> Generating…</> : '▶ Generate AI video'}</button></div>
            {statusText && <div className="studio-status" role="status"><div className="studio-status-top"><span>{statusText}</span><b>{progress}%</b></div><div className="studio-progress"><i style={{ width: progress + '%' }} /></div></div>}
            {error && <div className="error-box" role="alert">{error}</div>}
          </section>

          <section className="studio-card output-card">
            <div className="studio-card-title"><span className="studio-step">02</span><div><h2>Preview & download</h2><p>Generation complete hone par video yahan dikhegi.</p></div></div>
            {videoUrl ? <><video className="studio-video" controls playsInline src={videoDownloadUrl} onLoadedMetadata={(event) => { const d = event.currentTarget.duration; if (Number.isFinite(d)) { setDuration(d); setEndAt(d); } }} /><div className="studio-download-row"><a className="button-primary" href={videoDownloadUrl} download="kryptex-ai-video.mp4">↓ Download original</a><a className="button-secondary" href={videoUrl} target="_blank" rel="noreferrer">Open source ↗</a></div></> : <div className="video-placeholder"><span>▶</span><strong>Your video will appear here</strong><small>Generate video to see preview and editing tools.</small></div>}
          </section>
        </div>

        <section className="studio-card upload-editor-card">
          <div className="studio-card-title"><span className="studio-step">✦</span><div><h2>Upload your own video</h2><p>Apni video choose karo, AI ko batao kya edit chahiye, aur edited clip export karo.</p></div></div>
          <label className="upload-dropzone"><input type="file" accept="video/*" onChange={(event) => chooseUpload(event.target.files?.[0])} /><span className="upload-icon">↑</span><strong>{uploadFile ? uploadFile.name : 'Tap to upload a video'}</strong><small>MP4, MOV, WebM · up to 120 MB · file stays in your browser</small></label>
          {uploadPreview && <div className="upload-workspace"><video key={uploadPreview} className="studio-video" controls playsInline preload="metadata" src={uploadPreview} onLoadedMetadata={(event) => { const d = event.currentTarget.duration; if (Number.isFinite(d) && d > 0) { setUploadDuration(d); setUploadPreviewError(''); setUploadEditStatus('Video preview ready · ' + Math.round(d) + ' seconds'); } }} onError={() => { setUploadDuration(0); setUploadPreviewError('Phone browser is video codec ko preview nahi kar pa raha. Original file safe hai. Compatible MP4 banane ke liye neeche tap karo.'); }} />
            {uploadPreviewError && <div className="error-box" role="alert">{uploadPreviewError}<button className="button-secondary" type="button" disabled={uploadEditBusy} onClick={() => void convertUploadForPreview()}>Convert to compatible MP4</button></div>}
            <label className="field-label" htmlFor="ai-edit-request">DESCRIBE YOUR EDIT</label><textarea id="ai-edit-request" className="ai-edit-prompt" value={aiEditPrompt} onChange={(event) => setAiEditPrompt(event.target.value)} maxLength={500} placeholder="Example: Start thoda late karo aur ending se pehle cut kar do…" />
            <button className="button-primary" type="button" disabled={uploadEditBusy || !uploadDuration} onClick={() => void aiEditUploadedVideo()}>{uploadEditBusy ? '✦ AI editing…' : '✦ Edit my video with AI'}</button>
            {uploadEditStatus && <p className="status-note" role="status">{uploadEditStatus}</p>}{uploadEditError && <div className="error-box" role="alert">{uploadEditError}</div>}
            {uploadEditedUrl && <div className="edited-result"><video controls playsInline src={uploadEditedUrl} /><a className="button-primary" href={uploadEditedUrl} download="kryptex-ai-edited-video.mp4">↓ Download edited video</a></div>}
            <small className="editor-footnote">Note: AI video ko visually dekh nahi sakta; woh tumhari instructions aur duration ke basis par cut points suggest karta hai. Is version mein actual export trim/cut hai, effects/captions/music auto-apply nahi hote.</small>
          </div>}
        </section>

        {videoUrl && <section className="studio-card editor-card">
          <div className="studio-card-title"><span className="studio-step">03</span><div><h2>Quick video editor</h2><p>Video ka start aur end select karke short clip export karo. Original file unchanged rahegi.</p></div></div>
          <div className="editor-controls">
            <label><span className="field-label">START (SECONDS)</span><input type="number" min="0" max={duration || seconds} step="0.5" value={startAt} onChange={(event) => setStartAt(Number(event.target.value))} /></label>
            <label><span className="field-label">END (SECONDS)</span><input type="number" min="0.5" max={duration || seconds} step="0.5" value={endAt} onChange={(event) => setEndAt(Number(event.target.value))} /></label>
            <button className="button-primary" type="button" disabled={editBusy} onClick={exportTrim}>{editBusy ? 'Processing…' : '✂ Trim & export'}</button>
          </div>
          <p className="editor-hint">Note: Browser mein FFmpeg pehli baar download hota hai aur phone par heavy ho sakta hai. Trim keyframe ke paas snap ho sakta hai; 120 MB se badi files editor mein process nahi hongi.</p>
          {editProgress && <p className="status-note" role="status">{editProgress}</p>}
          {editorError && <div className="error-box" role="alert">{editorError}</div>}
          {editedUrl && <div className="edited-result"><video controls playsInline src={editedUrl} /><a className="button-primary" href={editedUrl} download="kryptex-edited-video.mp4">↓ Download edited video</a></div>}
          {!ffmpegReady && <small className="editor-footnote">Editor engine on-demand load hoga, isliye bina edit kiye extra download nahi hoga.</small>}
        </section>}
      </section>
    </main>
  );
}

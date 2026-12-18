// Voice audio stays in the browser. Never send MediaStream/PCM into WASM.
// C# may only call: init, register, unregister, accept, armAutoAccept, disarmAutoAccept, ignore, hangup, mute, connect, destroy, microphoneStatus, requestMicrophone, startRingtone, stopRingtone, listAudioDevices, setAudioInput, setAudioOutput, startLevelMeters, stopLevelMeters.
// microphoneStatus re-queries the Permissions API and reports OnMicrophoneStatus when the grant changes.
// Load exactly one SDK from token.provider (Twilio.Device or @signalwire/js).
(function (global) {
  const TWILIO_SDK = "https://cdn.jsdelivr.net/npm/@twilio/voice-sdk@2.19.0/dist/twilio.min.js";
  const SIGNALWIRE_SDK = "https://cdn.jsdelivr.net/npm/@signalwire/js@4.0.0-rc.5/+esm";
  const AUDIO_INPUT_KEY = "openline.audio.inputDeviceId";
  const AUDIO_OUTPUT_KEY = "openline.audio.outputDeviceId";

  const voice = {
    _provider: null,
    _device: null,
    _client: null,
    _call: null,
    _dotnet: null,
    _identity: null,
    _registering: null,
    _autoAcceptNext: false,
    _autoAcceptTimer: null,
    _swIncoming: null,
    _micPermission: null,
    _inputId: "default",
    _outputId: "default",
    _lastDevices: [],
    _audioCtx: null,
    _deviceWatch: false,
    _deviceWatchAudio: false,
    _levelActive: false,
    _levelRaf: null,
    _levelData: null,
    _inputMeter: null,
    _outputMeter: null,
    _ringAnalyser: null,
    _inputMonitorPromise: null
  };

  function loadAudioPrefs() {
    try {
      voice._inputId = localStorage.getItem(AUDIO_INPUT_KEY) || "default";
      voice._outputId = localStorage.getItem(AUDIO_OUTPUT_KEY) || "default";
    } catch (_) {
      voice._inputId = "default";
      voice._outputId = "default";
    }
  }

  function persistAudioPrefs() {
    try {
      localStorage.setItem(AUDIO_INPUT_KEY, voice._inputId || "default");
      localStorage.setItem(AUDIO_OUTPUT_KEY, voice._outputId || "default");
    } catch (_) {
      /* private mode */
    }
  }

  function outputSelectionSupported() {
    return typeof HTMLMediaElement !== "undefined"
      && typeof HTMLMediaElement.prototype.setSinkId === "function";
  }

  function ensureAudioCtx() {
    if (voice._audioCtx && voice._audioCtx.state !== "closed") return voice._audioCtx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    voice._audioCtx = new AC();
    return voice._audioCtx;
  }

  function callMediaStream(call, names) {
    if (!call) return null;
    for (const name of names) {
      try {
        const value = typeof call[name] === "function" ? call[name]() : call[name];
        if (value) return value;
      } catch (_) {
        /* SDK method may throw before media is ready */
      }
    }
    return null;
  }

  function disconnectMeter(meter) {
    if (!meter) return;
    try { meter.source?.disconnect(); } catch (_) { /* ignore */ }
    if (meter.owned && meter.stream) {
      meter.stream.getTracks().forEach((track) => {
        try { track.stop(); } catch (_) { /* ignore */ }
      });
    }
  }

  function attachStreamMeter(prev, stream, owned) {
    if (prev && prev.analyser && prev.stream && stream && prev.stream.id === stream.id) return prev;
    disconnectMeter(prev);
    const ctx = ensureAudioCtx();
    if (!ctx || !stream) return null;
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => { });
    }
    try {
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.45;
      source.connect(analyser);
      return { source, analyser, stream, owned: !!owned };
    } catch (_) {
      return null;
    }
  }

  function levelFromAnalyser(analyser) {
    if (!analyser) return 0;
    const len = analyser.fftSize;
    if (!voice._levelData || voice._levelData.length < len) {
      voice._levelData = new Uint8Array(len);
    }
    analyser.getByteTimeDomainData(voice._levelData);
    let sum = 0;
    for (let i = 0; i < len; i += 1) {
      const sample = (voice._levelData[i] - 128) / 128;
      sum += sample * sample;
    }
    const rms = Math.sqrt(sum / len);
    return Math.min(1, Math.pow(rms * 6.5, 0.65));
  }

  function setMeterEl(kind, level) {
    const value = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
    document.querySelectorAll(`[data-openline-level="${kind}"]`).forEach((el) => {
      el.style.setProperty("--level", value.toFixed(3));
      el.setAttribute("aria-valuenow", String(Math.round(value * 100)));
    });
  }

  function callInvitePending() {
    const call = voice._call;
    if (!call) return true;
    const status = typeof call.status === "function" ? call.status() : call.status;
    const value = String(status || "pending").toLowerCase();
    return value === "pending" || value === "ringing" || value === "created" || value === "";
  }

  function releaseOwnedInputMeter() {
    if (voice._inputMeter && voice._inputMeter.owned) {
      disconnectMeter(voice._inputMeter);
      voice._inputMeter = null;
    }
  }

  async function ensureInputMonitor() {
    const live = callMediaStream(voice._call, ["getLocalStream", "localStream"]);
    if (live) {
      voice._inputMeter = attachStreamMeter(voice._inputMeter, live, false);
      return;
    }
    if (!callInvitePending()) return;
    if (voice._inputMeter?.owned && voice._inputMeter.stream?.active) return;
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") return;
    const granted = await microphoneStatus();
    if (granted !== "granted") return;
    if (voice._inputMonitorPromise) {
      await voice._inputMonitorPromise;
      return;
    }
    voice._inputMonitorPromise = navigator.mediaDevices
      .getUserMedia({ audio: inputTrackConstraints(), video: false })
      .then((stream) => {
        const taken = callMediaStream(voice._call, ["getLocalStream", "localStream"]);
        if (taken || !voice._levelActive || !callInvitePending()) {
          stream.getTracks().forEach((track) => track.stop());
          if (taken) voice._inputMeter = attachStreamMeter(voice._inputMeter, taken, false);
          return;
        }
        voice._inputMeter = attachStreamMeter(voice._inputMeter, stream, true);
      })
      .catch(() => { })
      .finally(() => {
        voice._inputMonitorPromise = null;
      });
    await voice._inputMonitorPromise;
  }

  function refreshMeterSources() {
    const live = callMediaStream(voice._call, ["getLocalStream", "localStream"]);
    if (live) {
      voice._inputMeter = attachStreamMeter(voice._inputMeter, live, false);
    }
    const remote =
      callMediaStream(voice._call, ["getRemoteStream", "remoteStream"])
      || remoteAudio().srcObject;
    if (remote) {
      voice._outputMeter = attachStreamMeter(voice._outputMeter, remote, false);
    }
  }

  function paintLevels() {
    if (!voice._levelActive) return;
    refreshMeterSources();
    setMeterEl("input", levelFromAnalyser(voice._inputMeter?.analyser));
    setMeterEl(
      "output",
      Math.max(levelFromAnalyser(voice._outputMeter?.analyser), levelFromAnalyser(voice._ringAnalyser))
    );
    voice._levelRaf = requestAnimationFrame(paintLevels);
  }

  async function startLevelMeters() {
    voice._levelActive = true;
    if (!voice._levelRaf) {
      voice._levelRaf = requestAnimationFrame(paintLevels);
    }
    await ensureInputMonitor();
  }

  function stopLevelMeters() {
    voice._levelActive = false;
    if (voice._levelRaf) {
      cancelAnimationFrame(voice._levelRaf);
      voice._levelRaf = null;
    }
    disconnectMeter(voice._inputMeter);
    disconnectMeter(voice._outputMeter);
    voice._inputMeter = null;
    voice._outputMeter = null;
    setMeterEl("input", 0);
    setMeterEl("output", 0);
  }

  function mapDevices(devices, kind, fallback) {
    const list = [];
    const seen = new Set();
    (devices || []).forEach((device, index) => {
      if (device.kind !== kind) return;
      const id = device.deviceId || "default";
      if (seen.has(id)) return;
      seen.add(id);
      list.push({
        id,
        label: device.label || `${fallback} ${index + 1}`
      });
    });
    if (!list.some((device) => device.id === "default")) {
      list.unshift({ id: "default", label: "System default" });
    }
    return list;
  }

  function rememberDisconnected(list, savedId, kindLabel) {
    if (!savedId || savedId === "default") return list;
    if (list.some((device) => device.id === savedId)) return list;
    return [{ id: savedId, label: `Saved ${kindLabel} (disconnected)` }, ...list];
  }

  async function snapshot() {
    bindDeviceWatch();
    let devices = [];
    try {
      devices = await navigator.mediaDevices.enumerateDevices();
    } catch (_) {
      devices = [];
    }
    voice._lastDevices = devices;
    const inputs = rememberDisconnected(
      mapDevices(devices, "audioinput", "Microphone"),
      voice._inputId,
      "microphone"
    );
    const outputs = rememberDisconnected(
      mapDevices(devices, "audiooutput", "Speaker"),
      voice._outputId,
      "speaker"
    );
    return {
      inputs,
      outputs,
      inputId: voice._inputId || "default",
      outputId: voice._outputId || "default",
      outputSelectionSupported: outputSelectionSupported()
    };
  }

  function bindDeviceWatch() {
    if (voice._deviceWatch || !navigator.mediaDevices) return;
    voice._deviceWatch = true;
    const report = () => {
      void snapshot().then((state) => invoke("OnAudioDevices", state));
    };
    if (typeof navigator.mediaDevices.addEventListener === "function") {
      navigator.mediaDevices.addEventListener("devicechange", report);
    } else {
      navigator.mediaDevices.ondevicechange = report;
    }
  }

  function applyOutputElements() {
    const sink = !voice._outputId || voice._outputId === "default" ? "default" : voice._outputId;
    const audio = remoteAudio();
    audio.volume = 1;
    if (typeof audio.setSinkId === "function") {
      audio.setSinkId(sink).catch(() => { });
    }
    document.querySelectorAll("audio").forEach((el) => {
      el.volume = 1;
      if (el !== audio && typeof el.setSinkId === "function") {
        el.setSinkId(sink).catch(() => { });
      }
    });
  }

  function inputTrackConstraints() {
    const id = voice._inputId;
    if (!id || id === "default") return true;
    return { deviceId: { ideal: id } };
  }

  async function applyTwilioOutput() {
    const audio = voice._device && voice._device.audio;
    if (!audio) {
      applyOutputElements();
      return;
    }
    if (typeof audio.on === "function" && !voice._deviceWatchAudio) {
      voice._deviceWatchAudio = true;
      audio.on("deviceChange", () => {
        void snapshot().then((state) => invoke("OnAudioDevices", state));
      });
    }
    if (audio.isOutputSelectionSupported !== false) {
      const outputId = voice._outputId || "default";
      try { await audio.speakerDevices.set(outputId); } catch (_) { /* unsupported / missing id */ }
      try { await audio.ringtoneDevices.set(outputId); } catch (_) { /* unsupported / missing id */ }
    }
    applyOutputElements();
  }

  async function applyTwilioInput() {
    const audio = voice._device && voice._device.audio;
    if (!audio || typeof audio.setInputDevice !== "function") return;
    try {
      await audio.setInputDevice(voice._inputId || "default");
    } catch (_) {
      /* Firefox / missing device */
    }
  }

  async function prepareCallAudio() {
    releaseOwnedInputMeter();
    await applyTwilioOutput();
    await applyTwilioInput();
  }

  async function listAudioDevices() {
    return snapshot();
  }

  async function setAudioInput(id) {
    voice._inputId = id || "default";
    persistAudioPrefs();
    if (voice._call) await applyTwilioInput();
    if (voice._levelActive && callInvitePending()) {
      releaseOwnedInputMeter();
      await ensureInputMonitor();
    }
    return snapshot();
  }

  async function setAudioOutput(id) {
    voice._outputId = id || "default";
    persistAudioPrefs();
    await applyTwilioOutput();
    return snapshot();
  }

  loadAudioPrefs();

  function invoke(method, ...args) {
    if (!voice._dotnet) return;
    Promise.resolve(voice._dotnet.invokeMethodAsync(method, ...args)).catch((err) => {
      console.warn("OpenLine voice callback failed", method, err);
    });
  }

  function errorMessage(err) {
    if (!err) return "Voice error";
    const code = err.code || err.twilioError?.code;
    const text =
      typeof err === "string"
        ? err
        : err.message || err.description || err.twilioError?.message || String(err);
    if (code === 31000 || /\b31000\b/.test(text) || /UnknownError/i.test(text)) {
      return "Could not complete this call. If you called your own OpenLine number, answer on another signed-in device.";
    }
    return text;
  }

  function customParam(call, name) {
    const params = call && call.customParameters;
    if (!params) return "";
    if (typeof params.get === "function") {
      return params.get(name) || "";
    }
    if (typeof params === "object" && params[name]) {
      return params[name];
    }
    return "";
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[data-openline-sdk="${src}"]`);
      if (existing) {
        resolve();
        return;
      }
      const el = document.createElement("script");
      el.src = src;
      el.async = true;
      el.dataset.openlineSdk = src;
      el.onload = () => resolve();
      el.onerror = () => reject(new Error("Failed to load voice SDK"));
      document.head.appendChild(el);
    });
  }

  function remoteAudio() {
    let el = document.getElementById("openline-remote-audio");
    if (!el) {
      el = document.createElement("audio");
      el.id = "openline-remote-audio";
      el.autoplay = true;
      el.setAttribute("playsinline", "");
      el.hidden = true;
      document.body.appendChild(el);
    }
    return el;
  }

  function attachRemote(call) {
    const audio = remoteAudio();
    const apply = (stream) => {
      if (stream) audio.srcObject = stream;
      applyOutputElements();
      if (voice._levelActive && stream) {
        voice._outputMeter = attachStreamMeter(voice._outputMeter, stream, false);
      }
    };
    if (call.remoteStream$ && typeof call.remoteStream$.subscribe === "function") {
      call.remoteStream$.subscribe(apply);
    } else if (call.remoteStream) {
      apply(call.remoteStream);
    } else {
      applyOutputElements();
    }
  }

  function bindTwilioCall(call) {
    voice._call = call;
    let finished = false;

    function finish(method) {
      if (finished) return;
      finished = true;
      if (watch) clearInterval(watch);
      if (voice._call === call) voice._call = null;
      invoke(method);
    }

    const watch = setInterval(() => {
      const status = typeof call.status === "function" ? call.status() : "";
      if (status === "closed") finish("OnDisconnect");
    }, 400);

    call.on("accept", () => {
      applyOutputElements();
      invoke("OnConnect");
    });
    call.on("disconnect", () => finish("OnDisconnect"));
    call.on("cancel", () => finish("OnCancel"));
    call.on("reject", () => finish("OnCancel"));
    call.on("error", (err) => invoke("OnError", errorMessage(err)));
  }

  function bindSwCall(call) {
    voice._call = call;
    attachRemote(call);
    let finished = false;
    function finish(method) {
      if (finished) return;
      finished = true;
      if (voice._call === call) voice._call = null;
      invoke(method);
    }
    const status$ = call.status$ || call.state$;
    if (status$ && typeof status$.subscribe === "function") {
      status$.subscribe((state) => {
        const value = String(state || "").toLowerCase();
        if (value === "answered" || value === "active" || value === "connected") invoke("OnConnect");
        if (value === "hangup" || value === "ended" || value === "completed" || value === "destroy") {
          finish("OnDisconnect");
        }
        if (value === "cancel" || value === "canceled" || value === "rejected") finish("OnCancel");
      });
    }
    if (typeof call.on === "function") {
      call.on("destroy", () => finish("OnDisconnect"));
      call.on("hangup", () => finish("OnDisconnect"));
    }
  }

  function onSwIncoming(call) {
    if (!call) return;
    bindSwCall(call);
    const from = call.fromName && call.fromName !== "_undef_" ? call.fromName : call.from || "";
    const parentSid =
      (call.userVariables && (call.userVariables.parentCallSid || call.userVariables.ParentCallSid)) ||
      customParam(call, "parentCallSid") ||
      "";
    invoke("OnIncoming", String(from), String(parentSid));
    void acceptPending();
  }

  async function ensureTwilio() {
    if (typeof Twilio !== "undefined" && Twilio.Device) return;
    await loadScript(TWILIO_SDK);
    if (typeof Twilio === "undefined" || !Twilio.Device) {
      throw new Error("Twilio Voice SDK failed to load.");
    }
  }

  async function ensureSignalWire() {
    if (voice._swMod) return voice._swMod;
    const mod = await import(SIGNALWIRE_SDK);
    voice._swMod = mod;
    return mod;
  }

  async function initTwilio(token, identity) {
    await ensureTwilio();
    if (voice._device) {
      voice._device.updateToken(token);
      return;
    }
    const device = new Twilio.Device(token, {
      closeProtection: true,
      codecPreferences: ["opus", "pcmu"]
    });
    device.on("incoming", (call) => {
      bindTwilioCall(call);
      const from = (call.parameters && (call.parameters.From || call.parameters.from)) || call.from || "";
      const parentSid = customParam(call, "parentCallSid") || customParam(call, "ParentCallSid") || "";
      invoke("OnIncoming", String(from), String(parentSid));
      void acceptPending();
    });
    device.on("error", (err) => invoke("OnError", errorMessage(err)));
    voice._device = device;
    voice._identity = identity;
    await applyTwilioOutput();
  }

  async function initSignalWire(token, identity) {
    const mod = await ensureSignalWire();
    const SignalWire = mod.SignalWire || mod.default?.SignalWire;
    const StaticCredentialProvider =
      mod.StaticCredentialProvider || mod.default?.StaticCredentialProvider;
    if (!SignalWire || !StaticCredentialProvider) {
      throw new Error("SignalWire Browser SDK failed to load.");
    }
    if (voice._client && typeof voice._client.disconnect === "function") {
      try {
        await voice._client.disconnect();
      } catch (_) { /* ignore */ }
    }
    const client = new SignalWire(new StaticCredentialProvider({ token }), {
      skipRegister: true,
      skipConnection: true
    });
    voice._client = client;
    voice._identity = identity;
    if (voice._swIncoming && typeof voice._swIncoming.unsubscribe === "function") {
      voice._swIncoming.unsubscribe();
    }
    const stream = client.session?.incomingCalls$ || client.incomingCalls$;
    if (stream && typeof stream.subscribe === "function") {
      voice._swIncoming = stream.subscribe((calls) => {
        const ringing = (calls || []).find((item) => {
          const status = String(item.status || item.state || "").toLowerCase();
          return status === "ringing" || status === "created";
        });
        if (ringing) onSwIncoming(ringing);
      });
    }
    if (typeof client.on === "function") {
      client.on("incoming", onSwIncoming);
    }
  }

  async function init(token, identity, provider, dotnetRef) {
    voice._dotnet = dotnetRef;
    voice._identity = identity;
    const next = (provider || "twilio").toString().toLowerCase() === "signalwire" ? "signalwire" : "twilio";
    try {
      if (voice._provider && voice._provider !== next) {
        await destroyInternal();
        voice._dotnet = dotnetRef;
        voice._identity = identity;
      }
      voice._provider = next;
      if (next === "signalwire") {
        await initSignalWire(token, identity);
      } else {
        await initTwilio(token, identity);
      }
    } catch (err) {
      invoke("OnError", errorMessage(err));
    }
  }

  async function register() {
    if (voice._provider === "signalwire") {
      if (!voice._client) throw new Error("Voice is not initialized.");
      if (!voice._registering) {
        voice._registering = Promise.resolve()
          .then(() => (typeof voice._client.connect === "function" ? voice._client.connect() : null))
          .then(() => (typeof voice._client.register === "function" ? voice._client.register() : null))
          .finally(() => {
            voice._registering = null;
          });
      }
      await voice._registering;
      return;
    }
    if (!voice._device) {
      throw new Error("Voice is not initialized.");
    }
    if (!voice._registering) {
      voice._registering = voice._device.register().finally(() => {
        voice._registering = null;
      });
    }
    await voice._registering;
  }

  async function unregister() {
    if (voice._provider === "signalwire") {
      try {
        await voice._client?.unregister?.();
      } catch (_) { /* ignore */ }
      return;
    }
    if (!voice._device) return;
    try {
      await voice._device.unregister();
    } catch (_) { /* ignore */ }
  }

  function clearAutoAccept() {
    voice._autoAcceptNext = false;
    if (voice._autoAcceptTimer) {
      clearTimeout(voice._autoAcceptTimer);
      voice._autoAcceptTimer = null;
    }
  }

  async function acceptCall(call) {
    if (!call) return;
    await prepareCallAudio();
    if (typeof call.answer === "function") {
      await call.answer({ audio: inputTrackConstraints(), video: false });
      applyOutputElements();
      return;
    }
    if (typeof call.accept === "function") {
      await call.accept({ rtcConstraints: { audio: inputTrackConstraints() } });
      applyOutputElements();
    }
  }

  async function acceptPending() {
    if (!voice._autoAcceptNext || !voice._call) return;
    const call = voice._call;
    const status = typeof call.status === "function" ? call.status() : call.status || "pending";
    if (status && status !== "pending" && status !== "ringing" && status !== "created") return;
    clearAutoAccept();
    try {
      await acceptCall(call);
    } catch (err) {
      invoke("OnError", errorMessage(err));
    }
  }

  function armAutoAccept() {
    voice._autoAcceptNext = true;
    if (voice._autoAcceptTimer) clearTimeout(voice._autoAcceptTimer);
    voice._autoAcceptTimer = setTimeout(clearAutoAccept, 25000);
    return acceptPending();
  }

  function disarmAutoAccept() {
    clearAutoAccept();
  }

  function accept() {
    const call = voice._call;
    if (!call) return Promise.resolve();
    clearAutoAccept();
    return acceptCall(call).catch((err) => invoke("OnError", errorMessage(err)));
  }

  function ignore() {
    clearAutoAccept();
    const call = voice._call;
    try {
      call?.ignore?.();
      call?.reject?.();
    } catch (_) { /* ignore */ }
    if (voice._call === call) voice._call = null;
  }

  async function hangupCall(call) {
    if (!call) return;
    for (const method of ["disconnect", "hangup", "leave", "end", "destroy"]) {
      if (typeof call[method] === "function") {
        try {
          await call[method]();
        } catch (_) { /* ignore */ }
        return;
      }
    }
  }

  async function hangup() {
    stopRingtone();
    clearAutoAccept();
    await hangupCall(voice._call);
    try {
      voice._device?.disconnectAll();
    } catch (_) { /* ignore */ }
    voice._call = null;
    try {
      await voice._device?.audio?.unsetInputDevice();
    } catch (_) { /* ignore */ }
  }

  function mute(muted) {
    const call = voice._call;
    if (!call) return;
    if (typeof call.mute === "function") call.mute(!!muted);
    else if (typeof call.setMuted === "function") call.setMuted(!!muted);
    else if (call.localStream) {
      call.localStream.getAudioTracks().forEach((track) => {
        track.enabled = !muted;
      });
    }
  }

  async function connect(e164, fromE164) {
    if (voice._provider === "signalwire") {
      throw new Error("SignalWire outbound is placed by the Worker, not Fabric dial.");
    }
    if (!voice._device) {
      throw new Error("Voice is not initialized.");
    }
    const params = { To: e164, to: e164 };
    if (fromE164) {
      params.From = fromE164;
      params.from = fromE164;
    }
    await prepareCallAudio();
    const call = await voice._device.connect({
      params,
      rtcConstraints: { audio: inputTrackConstraints() }
    });
    bindTwilioCall(call);
    applyOutputElements();
    return "";
  }

  async function destroyInternal() {
    stopRingtone();
    clearAutoAccept();
    await hangup();
    try {
      await voice._device?.unregister();
    } catch (_) { /* ignore */ }
    try {
      voice._device?.destroy();
    } catch (_) { /* ignore */ }
    try {
      await voice._client?.unregister?.();
    } catch (_) { /* ignore */ }
    try {
      await voice._client?.disconnect?.();
    } catch (_) { /* ignore */ }
    if (voice._swIncoming && typeof voice._swIncoming.unsubscribe === "function") {
      voice._swIncoming.unsubscribe();
    }
    voice._device = null;
    voice._client = null;
    voice._call = null;
    voice._registering = null;
    voice._swIncoming = null;
    voice._provider = null;
    voice._deviceWatchAudio = false;
    stopLevelMeters();
    if (voice._audioCtx) {
      try { await voice._audioCtx.close(); } catch (_) { /* ignore */ }
      voice._audioCtx = null;
    }
  }

  async function destroy() {
    await destroyInternal();
    voice._dotnet = null;
  }

  function bindMicPermission(result) {
    if (!result || voice._micPermission === result) return;
    voice._micPermission = result;
    const report = () => invoke("OnMicrophoneStatus", result.state || "prompt");
    if (typeof result.addEventListener === "function") {
      result.addEventListener("change", report);
    } else {
      result.onchange = report;
    }
  }

  async function microphoneStatus() {
    let state = "prompt";
    try {
      if (navigator.permissions && navigator.permissions.query) {
        const result = await navigator.permissions.query({ name: "microphone" });
        bindMicPermission(result);
        if (result.state) state = result.state;
      }
    } catch (_) {
      /* Firefox / Safari may reject the query */
    }
    if (state === "granted") return "granted";
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (devices.some((device) => device.kind === "audioinput" && device.label)) {
        return "granted";
      }
    } catch (_) {
      /* enumerateDevices can throw before a gesture */
    }
    return state || "prompt";
  }

  async function requestMicrophone() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    stream.getTracks().forEach((track) => track.stop());
    const status = await microphoneStatus();
    const devices = await snapshot();
    invoke("OnAudioDevices", devices);
    return status;
  }

  function stopRingtone() {
    if (voice._ringTimer) {
      clearInterval(voice._ringTimer);
      voice._ringTimer = null;
    }
    if (voice._ringOsc) {
      try {
        voice._ringOsc.forEach((node) => node.stop());
      } catch (_) { /* ignore */ }
      voice._ringOsc = null;
    }
    if (voice._ringCtx) {
      try {
        voice._ringCtx.close();
      } catch (_) { /* ignore */ }
      voice._ringCtx = null;
    }
    voice._ringAnalyser = null;
  }

  function startRingtone() {
    stopRingtone();
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    voice._ringCtx = ctx;
    if (typeof ctx.setSinkId === "function" && voice._outputId && voice._outputId !== "default") {
      ctx.setSinkId(voice._outputId).catch(() => { });
    }
    const chirp = () => {
      if (!voice._ringCtx) return;
      if (ctx.state === "suspended") ctx.resume().catch(() => { });
      const gain = ctx.createGain();
      gain.gain.value = 0.08;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.45;
      gain.connect(analyser);
      analyser.connect(ctx.destination);
      voice._ringAnalyser = analyser;
      const oscs = [440, 480].map((freq) => {
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.value = freq;
        osc.connect(gain);
        osc.start();
        osc.stop(ctx.currentTime + 2);
        return osc;
      });
      voice._ringOsc = oscs;
    };
    chirp();
    voice._ringTimer = setInterval(chirp, 4000);
  }

  global.openLineVoice = {
    init,
    register,
    unregister,
    accept,
    armAutoAccept,
    disarmAutoAccept,
    ignore,
    hangup,
    mute,
    connect,
    destroy,
    microphoneStatus,
    requestMicrophone,
    startRingtone,
    stopRingtone,
    listAudioDevices,
    setAudioInput,
    setAudioOutput,
    startLevelMeters,
    stopLevelMeters
  };
})(window);

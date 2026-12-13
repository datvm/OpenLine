// Twilio Voice lives entirely in the browser. Never send MediaStream/PCM into WASM.
// C# may only call: init, register, unregister, accept, ignore, hangup, mute, connect, destroy.
// reject() is not a claiming action and is unused — End call hangs up everyone via the Worker.
(function (global) {
  const voice = {
    _device: null,
    _call: null,
    _dotnet: null,
    _identity: null,
    _registering: null
  };

  function invoke(method, ...args) {
    if (!voice._dotnet) return;
    Promise.resolve(voice._dotnet.invokeMethodAsync(method, ...args)).catch((err) => {
      console.warn('OpenLine voice callback failed', method, err);
    });
  }

  function errorMessage(err) {
    if (!err) return 'Voice error';
    if (typeof err === 'string') return err;
    return err.message || err.description || err.twilioError?.message || String(err);
  }

  function customParam(call, name) {
    const params = call && call.customParameters;
    if (!params) return '';
    if (typeof params.get === 'function') {
      return params.get(name) || '';
    }
    if (typeof params === 'object' && params[name]) {
      return params[name];
    }
    return '';
  }

  function bindCall(call) {
    voice._call = call;

    call.on('accept', () => invoke('OnConnect'));
    call.on('disconnect', () => {
      if (voice._call === call) voice._call = null;
      invoke('OnDisconnect');
    });
    call.on('cancel', () => {
      if (voice._call === call) voice._call = null;
      invoke('OnCancel');
    });
    call.on('reject', () => {
      if (voice._call === call) voice._call = null;
      invoke('OnCancel');
    });
    call.on('error', (err) => invoke('OnError', errorMessage(err)));
  }

  async function init(token, identity, dotnetRef) {
    voice._dotnet = dotnetRef;
    voice._identity = identity;

    if (typeof Twilio === 'undefined' || !Twilio.Device) {
      invoke('OnError', 'Twilio Voice SDK failed to load.');
      return;
    }

    if (voice._device) {
      voice._device.updateToken(token);
      return;
    }

    const device = new Twilio.Device(token, {
      closeProtection: true,
      codecPreferences: ['opus', 'pcmu']
    });

    device.on('incoming', (call) => {
      bindCall(call);
      const from = (call.parameters && (call.parameters.From || call.parameters.from))
        || call.from
        || '';
      const parentSid = customParam(call, 'parentCallSid') || customParam(call, 'ParentCallSid') || '';
      invoke('OnIncoming', String(from), String(parentSid));
    });

    device.on('error', (err) => invoke('OnError', errorMessage(err)));
    device.on('unregistered', () => { /* C# tracks register() success */ });

    voice._device = device;
  }

  async function register() {
    if (!voice._device) {
      throw new Error('Voice is not initialized.');
    }
    if (!voice._registering) {
      voice._registering = voice._device.register().finally(() => {
        voice._registering = null;
      });
    }
    await voice._registering;
  }

  async function unregister() {
    if (!voice._device) return;
    try {
      await voice._device.unregister();
    } catch (_) { /* ignore */ }
  }

  function accept() {
    voice._call?.accept();
  }

  function ignore() {
    try {
      voice._call?.ignore();
    } catch (_) { /* ignore */ }
  }

  function hangup() {
    try {
      voice._call?.disconnect();
    } catch (_) { /* ignore */ }
    try {
      voice._device?.disconnectAll();
    } catch (_) { /* ignore */ }
    voice._call = null;
  }

  function mute(muted) {
    voice._call?.mute(!!muted);
  }

  async function connect(e164) {
    if (!voice._device) {
      throw new Error('Voice is not initialized.');
    }
    const call = await voice._device.connect({
      params: { To: e164, to: e164 }
    });
    bindCall(call);
  }

  function destroy() {
    hangup();
    try {
      voice._device?.unregister();
    } catch (_) { /* ignore */ }
    try {
      voice._device?.destroy();
    } catch (_) { /* ignore */ }
    voice._device = null;
    voice._call = null;
    voice._dotnet = null;
    voice._registering = null;
  }

  global.openLineVoice = {
    init,
    register,
    unregister,
    accept,
    ignore,
    hangup,
    mute,
    connect,
    destroy
  };
})(window);

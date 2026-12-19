// Installed before page scripts. Keep the authenticated sender private and spend
// one trusted gesture per action, including programmatic clicks from export buttons.
(function installSpaceActions(send, base, local, read, observeCopy, observeRead, observeMedia, sdk) {
  'use strict';
  const URLClass = URL, later = setTimeout.bind(window);
  const nativeFetch = window.fetch.bind(window);
  const maxBytes = 16 * 1024 * 1024;
  let gesture, sequence = 0;
  const pending = new Map();
  const remember = event => {
    if (!event.isTrusted || (event.type === 'keydown' && !['Enter',' '].includes(event.key))) return;
    gesture = event;
    later(() => { if (gesture === event) gesture = null; }, 0);
  };
  window.addEventListener('click', remember, true);
  window.addEventListener('keydown', remember, true);
  function consume() {
    if (!gesture || !gesture.eventPhase) return false;
    gesture = null;
    return true;
  }
  function finish(id, ok) {
    const callback = pending.get(id);
    pending.delete(id);
    callback?.(ok);
  }
  observeCopy(finish);
  function writeText(value) {
    return new Promise((resolve, reject) => {
      if (typeof value !== 'string' || value.length > 1048576 || !consume()) {
        reject(new DOMException('User action required', 'NotAllowedError'));
        return;
      }
      const id = ++sequence;
      pending.set(id, ok => ok ? resolve() : reject(new DOMException('Copy failed', 'NotAllowedError')));
      later(() => finish(id, false), 120000);
      send({type:'copy', text:value, id});
    });
  }
  try { Object.defineProperty(navigator, 'clipboard', {value:Object.freeze({writeText})}); } catch {}
  async function save(url, name) {
    try {
      let blob;
      if (['blob:', 'data:'].includes(url.protocol)) blob = await (await nativeFetch(url.href)).blob();
      else if (!read) return send({type:'file', name, url:url.href});
      else blob = await read(url);
      if (!blob || blob.size > maxBytes) throw Error();
      const reader = new FileReader();
      reader.onerror = () => send({type:'unavailable'});
      reader.onload = () => send({type:'download',name,base64:reader.result.split(',')[1]});
      reader.readAsDataURL(blob);
    } catch { send({type:'unavailable'}); }
  }
  function follow(raw, download) {
    if (!consume()) return;
    try {
      const url = new URLClass(raw, base);
      if (url.username || url.password) throw Error();
      const here = url.protocol === base.protocol && url.host === base.host;
      if (!here && ['https:', 'http:'].includes(url.protocol)) {
        send({type:'external', url:url.href});
      } else if (download !== null && (here || ['data:', 'blob:'].includes(url.protocol))) {
        const name = (download || (here && decodeURIComponent(url.pathname.split('/').pop())) || 'download')
          .replace(/[\\/:\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_').replace(/^\.+/, '').slice(0,160);
        void save(url, name || 'download');
      } else if (here) local(url);
      else throw Error();
    } catch { send({type:'unavailable'}); }
  }
  window.open = raw => { follow(String(raw), null); return null; };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.isConnected) return click.call(this);
    if (this.hasAttribute('href')) follow(this.getAttribute('href'), this.getAttribute('download'));
  };
  window.addEventListener('click', event => {
    const anchor = event.composedPath().find(el => el?.matches?.('a[href],area[href]'));
    if (!anchor || event.defaultPrevented) return;
    const raw = anchor.getAttribute('href');
    if (!raw || raw.startsWith('#')) return;
    event.preventDefault();
    follow(raw, anchor.getAttribute('download'));
  });
  // Both renderers keep the page offline. Serialize privileged reads so a grid
  // of images cannot race consent sheets or fill the host's request queue.
  if (typeof document !== 'undefined') {
    const reads = new Map();
    let tail = Promise.resolve(), queued = 0;
    observeRead(({id, result}) => reads.get(id)?.(result));
    function request(action) {
      if (queued >= 48) return Promise.reject(new TypeError('Too many space requests'));
      queued++;
      // A file picker needs the current user activation, not a delayed image slot.
      const immediate = action.type === 'pickFiles' || action.type === 'media';
      const next = (immediate ? Promise.resolve() : tail).then(() => new Promise((resolve,reject) => {
        const id = ++sequence;
        const timeout = later(() => finishRead({error:3}), 120000);
        function finishRead(result) {
          clearTimeout(timeout);
          reads.delete(id);
          if (result && !result.error) resolve(result);
          else reject(new DOMException('Space request failed',result?.error === 1 ? 'NotAllowedError' : result?.error === 3 ? 'TimeoutError' : 'NetworkError'));
        }
        reads.set(id,finishRead);
        send({...action,id});
      }));
      const done = next.catch(()=>{}).finally(()=>{ queued--; });
      if (!immediate) tail = done;
      return next;
    }
    // An opaque remote frame cannot ask the browser for devices itself. Only
    // the paired shell holds the physical tracks, never the remote server.
    let activeMedia, mediaVersion = 0;
    function releaseMedia(notify = true) {
      mediaVersion++;
      const media = activeMedia;
      activeMedia = null;
      if (!media) return;
      for (const track of media.tracks) {
        if (track.readyState === 'ended') continue;
        media.stop.call(track);
        track.dispatchEvent(new Event('ended'));
      }
      media.audio?.close().catch(()=>{});
      if (read && notify) send({type:'stopMedia',session:media.session});
    }
    const localCapture = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
    async function getUserMedia(constraints) {
      const camera = !!constraints?.video, microphone = !!constraints?.audio;
      if (!camera && !microphone) throw TypeError('Missing media constraints');
      if (!consume()) throw new DOMException('User action required','NotAllowedError');
      releaseMedia();
      const version = mediaVersion;
      const audio = read && microphone ? new AudioContext() : null;
      if (audio) void audio.resume().catch(()=>{});
      let result;
      try {
        result = await request({type:'media',camera,microphone});
        if (version !== mediaVersion) throw new DOMException('Capture stopped','AbortError');
        let stream, canvas, destination;
        if (!read) {
          stream = await localCapture({video:camera,audio:microphone});
        } else {
          stream = new MediaStream();
          if (camera) {
            canvas = document.createElement('canvas');
            canvas.width = result.width;
            canvas.height = result.height;
            stream.addTrack(canvas.captureStream(20).getVideoTracks()[0]);
          }
          if (audio) {
            destination = audio.createMediaStreamDestination();
            stream.addTrack(destination.stream.getAudioTracks()[0]);
          }
        }
        if (version !== mediaVersion) {
          stream.getTracks().forEach(t=>t.stop());
          throw new DOMException('Capture stopped','AbortError');
        }
        const tracks = stream.getTracks(), stop = MediaStreamTrack.prototype.stop;
        const media = activeMedia = {tracks,stop,audio,destination,canvas,session:result.session,at:0};
        for (const t of tracks) {
          const ended = () => {
            if (activeMedia !== media) return;
            if (read) send({type:'stopMedia',session:media.session,kind:t.kind});
            if (tracks.every(track=>track.readyState === 'ended')) releaseMedia(false);
          };
          t.addEventListener('ended',ended,{once:true});
          t.stop = () => { stop.call(t); ended(); };
        }
        return stream;
      } catch (error) {
        if (result?.session) send({type:'stopMedia',session:result.session});
        if (audio) void audio.close().catch(()=>{});
        throw error;
      }
    }
    function deliverMedia(data) {
      const media = activeMedia;
      if (!media || data.session !== media.session) { data.bitmap?.close(); return; }
      if (data.stopped) { releaseMedia(false); return; }
      if (data.bitmap) {
        media.canvas?.getContext('2d').drawImage(data.bitmap,0,0);
        data.bitmap.close();
      }
      if (data.samples && media.audio) {
        const ctx = media.audio;
        if (ctx.state !== 'running' || media.at > ctx.currentTime + 0.35) return;
        const source = ctx.createBufferSource();
        source.buffer = ctx.createBuffer(1,data.samples.length,data.rate);
        source.buffer.copyToChannel(data.samples,0);
        source.connect(media.destination);
        media.at = Math.max(media.at,ctx.currentTime + 0.015);
        source.start(media.at);
        media.at += source.buffer.duration;
      }
    }
    if (read || localCapture) {
      const devices = navigator.mediaDevices || {};
      Object.defineProperty(devices,'getUserMedia',{value:getUserMedia});
      if (!navigator.mediaDevices) Object.defineProperty(navigator,'mediaDevices',{value:devices});
    }
    window.addEventListener('pupu-stop-media',()=>releaseMedia(false));
    window.addEventListener('pagehide',()=>releaseMedia());
    if (read) {
      observeMedia(deliverMedia);
      async function pick(input) {
        if (input.disabled || input.webkitdirectory || !consume()) return;
        try {
          const {files} = await request({type:'pickFiles',multiple:input.multiple,accept:input.accept});
          const transfer = new DataTransfer();
          for (const file of files) transfer.items.add(file);
          input.files = transfer.files;
          input.dispatchEvent(new Event('input',{bubbles:true}));
          input.dispatchEvent(new Event('change',{bubbles:true}));
        } catch { input.dispatchEvent(new Event('cancel',{bubbles:true})); }
      }
      const fileInput = el => el instanceof HTMLInputElement && el.type === 'file';
      window.addEventListener('click',event=>{
        const input = event.composedPath()[0];
        if (!fileInput(input)) return;
        event.preventDefault();
        void pick(input);
      },true);
      const originalClick = HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click = function() {
        if (fileInput(this)) void pick(this);
        else originalClick.call(this);
      };
      const showPicker = HTMLInputElement.prototype.showPicker;
      if (showPicker) HTMLInputElement.prototype.showPicker = function() {
        if (fileInput(this)) void pick(this);
        else showPicker.call(this);
      };
    }
    const geo = {
      getCurrentPosition(success, failure) {
        if (typeof success !== 'function') throw TypeError('Expected a position callback');
        request({type:'location'}).then(position => success(position), error => {
          const denied = error.name === 'NotAllowedError';
          failure?.({code:denied ? 1 : error.name === 'TimeoutError' ? 3 : 2, message:error.message, PERMISSION_DENIED:1, POSITION_UNAVAILABLE:2, TIMEOUT:3});
        });
      },
    };
    Object.defineProperty(navigator,'geolocation',{value:Object.freeze(geo)});
    function remote(raw) {
      if (!/^https?:|^\/\//i.test(raw)) return null;
      const url = new URLClass(raw, 'https://space.invalid/');
      if (url.protocol !== 'https:' || url.port || url.username || url.password || url.href.length > 4096 ||
          !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(url.hostname)) throw TypeError('Expected public HTTPS');
      url.hash = '';
      return url.href;
    }
    window.fetch = async (input, options = {}) => {
      const url = remote(input?.url || String(input));
      if (!url) return nativeFetch(input,options);
      if ((options.method || input.method || 'GET').toUpperCase() !== 'GET' || options.body != null ||
          (options.credentials || input.credentials) === 'include' ||
          [...new Headers(options.headers || input.headers).keys()].some(k=>k !== 'accept'))
        throw TypeError('Only public GET supported');
      const signal = options.signal || input.signal;
      signal?.throwIfAborted();
      const {base64,mime} = await request({type:'network',url,imageOnly:false});
      signal?.throwIfAborted();
      return new Response(Uint8Array.from(atob(base64), c=>c.charCodeAt(0)),{headers:{'content-type':mime}});
    };
    // Never navigate the privileged renderer to a third party. Remote documents
    // are inert previews. Local child pages can run their own inline scripts.
    const framed = new WeakMap();
    async function embed(el) {
      const raw = el.getAttribute('src') || el.dataset.pupuFrame;
      if (!raw || framed.get(el) === raw) return;
      framed.set(el,raw);
      const current = () => el.isConnected && framed.get(el) === raw;
      el.removeAttribute('srcdoc');
      try {
        const external = remote(raw);
        const url = new URLClass(raw,base);
        let html;
        if (external) {
          const result = await request({type:'embed',url:external});
          if (result.mime !== 'text/html') throw TypeError();
          html = new TextDecoder().decode(Uint8Array.from(atob(result.base64),c=>c.charCodeAt(0)));
        } else {
          if (url.protocol !== base.protocol || url.host !== base.host || !/\.html?$/i.test(url.pathname)) throw TypeError();
          const file = read ? read(url) : await nativeFetch(url.href);
          if (!file || (file.type && read && file.type !== 'text/html')) throw TypeError();
          html = await file.text();
        }
        if (!current()) return;
        const child = new DOMParser().parseFromString(html,'text/html');
        child.querySelectorAll('iframe,object,embed,base,meta[http-equiv],link,script[src]').forEach(n=>n.remove());
        if (external) {
          child.querySelectorAll('script,form,input,button,video,audio').forEach(n=>n.remove());
          for (const n of child.querySelectorAll('[href]')) n.removeAttribute('href');
        }
        const policy = child.createElement('meta');
        policy.httpEquiv = 'Content-Security-Policy';
        policy.content = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'" +
          (external ? '' : "; script-src 'unsafe-inline'");
        child.head.prepend(policy);
        el.setAttribute('sandbox', external ? '' : 'allow-scripts');
        el.removeAttribute('allow');
        el.referrerPolicy = 'no-referrer';
        el.srcdoc = '<!doctype html>' + child.documentElement.outerHTML;
      } catch {
        if (current()) {
          el.dispatchEvent(new Event('error'));
          if (/^https:\/\//i.test(raw)) {
            const link = document.createElement('a');
            link.href = raw;
            link.textContent = new URLClass(raw).hostname + ' ↗';
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            el.replaceWith(link);
          }
        }
      }
    }
    const pendingImages = new WeakMap();
    function image(el) {
      if (el.tagName === 'IFRAME') { void embed(el); return; }
      const img = el.tagName === 'IMG';
      const raw = img ? el.getAttribute('src') : el.style?.backgroundImage?.match(/^url\(["']?(https:\/\/[^"')]+)["']?\)$/i)?.[1];
      if (!raw || !/^https:\/\//i.test(raw) || pendingImages.get(el) === raw) return;
      let url;
      try { url = remote(raw); } catch { return; }
      pendingImages.set(el,raw);
      const current = () => el.isConnected && pendingImages.get(el) === raw &&
        (img ? el.getAttribute('src') === raw : el.style.backgroundImage.includes(raw));
      request({type:'network',url,imageOnly:true}).then(({mime,base64}) => {
        if (!current()) return;
        const data = 'data:' + mime + ';base64,' + base64;
        if (img) el.src = data;
        else el.style.backgroundImage = 'url("' + data + '")';
      }, () => {
        if (img && current()) el.dispatchEvent(new Event('error'));
      }).finally(()=>{ if (pendingImages.get(el) === raw) pendingImages.delete(el); });
    }
    window.addEventListener('error',e=>{
      if (e.isTrusted && pendingImages.has(e.target)) e.stopImmediatePropagation();
    },true);
    new MutationObserver(changes=>{
      for (const change of changes) {
        if (change.type === 'attributes') image(change.target);
        for (const el of change.addedNodes) {
          if (el.nodeType !== 1) continue;
          image(el);
          el.querySelectorAll('img[src],[style],iframe').forEach(image);
        }
      }
    }).observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['src','style']});
  }
  const runTask = taskId => {
    if (typeof taskId !== 'string' || (sdk && !sdk.tasks?.includes(taskId)) || !consume()) return false;
    send({type:'task',taskId});
    return true;
  };
  // Install before the first inline script on both WebKit and the paired page.
  // These describe host support only. Every action still goes through host checks.
  if (sdk?.spaceId) {
    const capabilities = Object.freeze({
      persistentStorage: !!sdk.persistent, updateModelContext: !!sdk.context,
      runTask: !!sdk.tasks?.length, requestRefresh:true,
      camera: !!sdk.media, microphone: !!sdk.media, location: !!sdk.location,
      pickFiles:true, network:true, embed:true,
    });
    window.pupuSpace = Object.freeze({
      version:1, spaceId:sdk.spaceId, capabilities, runTask,
      requestRefresh() {
        if (!consume()) return false;
        send({type:'refresh'});
        return true;
      },
      updateModelContext(state) {
        if (!capabilities.updateModelContext || !state || typeof state !== 'object' || Array.isArray(state)) return false;
        try {
          const json = JSON.stringify(state);
          if (!json || new TextEncoder().encode(json).length > 8000) return false;
          const copy = JSON.parse(json);
          if (!copy || typeof copy !== 'object' || Array.isArray(copy)) return false;
          send({type:'context',state:copy});
          return true;
        } catch { return false; }
      },
    });
  }
  return runTask;
})

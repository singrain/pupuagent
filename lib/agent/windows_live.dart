import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show ValueNotifier;

import '../l10n/pupu_localizations.dart';

/// A browser grants display capture. Only one fresh local preview is retained.
class WindowsLive {
  WindowsLive._(this._server) {
    _timer = Timer(const Duration(minutes: 3), close);
    _server.listen(_handle, onError: (_) => close());
  }

  static Future<WindowsLive> start() async =>
      WindowsLive._(await HttpServer.bind(InternetAddress.loopbackIPv4, 0));

  final HttpServer _server;
  final _frame = Completer<Uint8List?>();
  final _key = base64Url.encode(
    List<int>.generate(32, (_) => Random.secure().nextInt(256)),
  );
  late final Timer _timer;
  late final String _origin = 'http://127.0.0.1:${_server.port}';
  String get url => '$_origin/#$_key';
  Future<Uint8List?> get frame => _frame.future;
  final preview = ValueNotifier<Uint8List?>(null);
  Timer? _expiry;
  bool _reading = false;
  bool _claimed = false;
  bool _closed = false;

  void close() {
    if (_closed) return;
    _closed = true;
    _expiry?.cancel();
    preview.value = null;
    _timer.cancel();
    if (!_frame.isCompleted) _frame.complete(null);
    unawaited(_server.close(force: true));
  }

  Future<void> _handle(HttpRequest request) async {
    final response = request.response;
    bool receiving = false;
    try {
      response.headers
        ..set('Cache-Control', 'no-store')
        ..set('Referrer-Policy', 'no-referrer')
        ..set(
          'Content-Security-Policy',
          "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; connect-src 'self'; media-src blob:; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
        );
      if (request.headers.value('host') != Uri.parse(_origin).authority ||
          _claimed ||
          _closed) {
        response.statusCode = 403;
      } else if (request.method == 'GET' && request.uri.path == '/') {
        response.headers.contentType = ContentType.html;
        response.write(_page());
      } else if (request.method == 'POST' &&
          request.uri.path == '/active' &&
          request.headers.value('origin') == _origin &&
          request.headers.value('x-pupu') == _key) {
        response.statusCode = 204;
      } else if (request.method == 'POST' &&
          request.uri.path == '/stop' &&
          request.headers.value('origin') == _origin &&
          request.headers.value('x-pupu') == _key) {
        response.statusCode = 204;
        await response.close();
        close();
        return;
      } else if (request.method == 'POST' &&
          !_reading &&
          (request.uri.path == '/frame' || request.uri.path == '/preview') &&
          request.headers.value('origin') == _origin &&
          request.headers.value('x-pupu') == _key &&
          request.headers.contentType?.mimeType == 'image/jpeg' &&
          request.contentLength >= 4 &&
          request.contentLength <= 2097152) {
        receiving = true;
        _reading = true;
        _claimed = request.uri.path == '/frame';
        final data = BytesBuilder(copy: false);
        await for (final chunk in request.timeout(
          const Duration(seconds: 10),
        )) {
          data.add(chunk);
        }
        final bytes = data.takeBytes();
        if (_closed) return;
        if (bytes.length != request.contentLength ||
            bytes[0] != 255 ||
            bytes[1] != 216 ||
            bytes[bytes.length - 2] != 255 ||
            bytes.last != 217) {
          response.statusCode = 400;
        } else {
          response.statusCode = 204;
          if (!_claimed) {
            // The client can receive 204 before response.close() completes.
            _reading = false;
            _expiry?.cancel();
            _expiry = Timer(const Duration(seconds: 5), close);
            preview.value = bytes;
            await response.close();
            return;
          }
          await response.close();
          if (_closed) return;
          if (!_frame.isCompleted) _frame.complete(bytes);
          close();
          return;
        }
      } else {
        response.statusCode = 403;
      }
      await response.close();
      if (receiving && response.statusCode == 400) {
        close();
      }
    } catch (_) {
      if (receiving) close();
    }
  }

  String _page() =>
      '''<!doctype html><meta charset="utf-8"><title>Pupu Live</title>
<style>body{font:16px system-ui;color:#283344;margin:6vh auto;width:min(90%,960px)}
button{border:0;border-radius:20px;padding:12px 20px;margin:8px;background:#283344;color:white;cursor:pointer}
video{width:100%;max-height:65vh;border-radius:18px;background:#eef2f6}button:disabled{opacity:.45}</style>
<h2>Pupu Live</h2><p id="note">${tr('画面仅在本机预览。选取一帧后，回到聊天确认发送。')}</p>
<video autoplay muted playsinline></video>
<button id="choose">${tr('选择窗口')}</button><button id="take" disabled>${tr('选取这一帧')}</button>
<button id="share" disabled>${tr('持续预览')}</button>
<button id="stop">${tr('停止')}</button>
<script>
const key=location.hash.slice(1), video=document.querySelector('video');
history.replaceState(null,'','/');
const choose=document.querySelector('#choose'),take=document.querySelector('#take'),note=document.querySelector('#note');
const share=document.querySelector('#share');
let ended=false, sharing=false, pending=false;
function end(){
  if(ended)return;
  ended=true;stopCapture();
  note.textContent=${jsonEncode(tr('共享已停止。'))};
  fetch('/stop',{method:'POST',headers:{'X-Pupu':key},keepalive:true}).catch(()=>{});
}
function stopCapture(){
  for(const track of video.srcObject?.getTracks() || [])track.stop();
  video.srcObject=null;share.disabled=take.disabled=true;choose.disabled=ended;
}
const fail=()=>{stopCapture();note.textContent=${jsonEncode(tr('画面获取失败，请重新打开实时协助。'))}};
choose.onclick=async()=>{
  choose.disabled=true;
  try{
    const stream=await navigator.mediaDevices.getDisplayMedia({video:true,audio:false});
    if(ended){stream.getTracks().forEach(t=>t.stop());return}
    video.srcObject=stream;
    stream.getVideoTracks()[0].onended=end;
    await video.play();
    share.disabled=take.disabled=!video.videoWidth;
  }catch{fail()}
};
async function capture(single){
  if(ended || pending)return;
  pending=true;
  try{
    const canvas=document.createElement('canvas');
    const scale=Math.min(1,1600/Math.max(video.videoWidth,video.videoHeight));
    canvas.width=video.videoWidth*scale;canvas.height=video.videoHeight*scale;
    canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
    if(single){ended=true;stopCapture()}
    const body=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.85));
    if(!single && ended)return;
    if(!body || !(await fetch(single?'/frame':'/preview',{method:'POST',headers:{'X-Pupu':key},body})).ok)throw Error();
    if(single)note.textContent=${jsonEncode(tr('已放入聊天草稿，可以关闭此页。'))};
  }catch{if(single||!ended){end();fail()}}finally{pending=false}
}
take.onclick=()=>capture(true);
share.onclick=()=>{
  if(ended||sharing||pending)return;
  sharing=true;share.disabled=take.disabled=true;
  note.textContent=${jsonEncode(tr('正在本机预览。回到聊天，每次发送会附上当前画面。'))};
  capture(false);
};
document.querySelector('#stop').onclick=end;
const check=setInterval(async()=>{
  if(ended){clearInterval(check);return}
  try{
    const response=await fetch('/active',{method:'POST',headers:{'X-Pupu':key},signal:AbortSignal.timeout(1800)});
    if(!response.ok)throw Error();
    if(sharing && !ended)await capture(false);
  }catch{if(!ended)end()}
},1000);
window.onpagehide=end;
setTimeout(end,180000);
</script>''';
}

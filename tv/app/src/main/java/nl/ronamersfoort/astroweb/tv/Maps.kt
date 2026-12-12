package nl.ronamersfoort.astroweb.tv

import android.annotation.SuppressLint
import android.net.Uri
import android.view.KeyEvent
import android.webkit.WebResourceRequest
import android.webkit.WebResourceError
import android.webkit.WebResourceResponse
import android.webkit.SslErrorHandler
import android.net.http.SslError
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.*
import androidx.compose.ui.viewinterop.AndroidView
import androidx.tv.material3.Text

private data class CaptureView(val slug:String, val title:String, val description:String, val icon:Int)

private fun views(photo:Photo, maps:Boolean, en:Boolean) = buildList {
    fun text(nl:String, english:String) = if(en) english else nl
    if (maps) {
        if ("explorer" in photo.explorations) add(CaptureView("explorer",text("Verkenner","Explorer"),
            text("Vlieg vanaf de telescoop door het gouden kader naar je foto.","Fly from the telescope through the golden frame into your photograph."),R.drawable.ic_explore))
        add(CaptureView("sky",text("Skykaart","Sky chart"),
            text("Volg de hemel boven de opnamelocatie.","Follow the sky above the observing site."),R.drawable.ic_sky))
        add(CaptureView("polar",text("Poolkaart","Polar chart"),
            text("Vind het opnamekader tussen de sterrenbeelden.","Find the capture among the constellations."),R.drawable.ic_polar))
        if (photo.milkyWay) add(CaptureView("galaxy",text("Melkweg","Milky Way"),
            text("Bekijk de positie van het object van bovenaf.","See where the object lies in our galaxy."),R.drawable.ic_galaxy))
    } else {
        add(CaptureView("discover",text("Wat zie ik?","What am I seeing?"),
            text("Bekijk de benoemde onderdelen van deze foto.","Explore the named features in this photograph."),R.drawable.ic_explore))
        add(CaptureView("night",text("Opnamenacht en vanavond","Capture night and tonight"),
            text("Vergelijk de baan van het object op beide nachten.","Compare the path of the object on both nights."),R.drawable.ic_date))
        if ("mosaic" in photo.explorations) add(CaptureView("mosaic",text("Hemelmozaïek","Sky mosaic"),
            text("Bekijk de overlappende opnamen als één geheel.","See overlapping captures in a single view."),R.drawable.ic_photo))
        if ("solar" in photo.explorations) add(CaptureView("solar",text("Zonvergelijking","Solar comparison"),
            text("Vergelijk je opname met beelden van de zonnesatelliet SDO.","Compare your capture with Solar Dynamics Observatory images."),R.drawable.ic_star))
    }
}

@Composable internal fun CaptureViews(photo:Photo,en:Boolean,foreground:Boolean,section:String,entry:String,leave:()->Unit) {
    val maps=section=="maps"
    val items=remember(photo,section,en) { views(photo,maps,en) }
    var selected by rememberSaveable(photo.id,section) { mutableStateOf(items.find { it.slug==entry }?.slug ?: items.first().slug) }
    var full by rememberSaveable(photo.id,section) { mutableStateOf(items.any { it.slug==entry }) }
    val focus=remember(items) { items.associate { it.slug to FocusRequester() } }
    val active=items.firstOrNull { it.slug==selected } ?: items.first()
    BackHandler { if(full) full=false else leave() }
    if(full) {
        val asset=when(active.slug){
            "discover","night" -> "viewing.html"
            "explorer","mosaic","solar" -> "observatory.html"
            else -> "map.html"
        }
        RemoteCanvas(asset,photo.id,active.slug,en,foreground=foreground,leave={full=false})
        return
    }
    Box(Modifier.fillMaxSize()) {
        NebulaBackdrop(photo.poster)
        Column(Modifier.fillMaxSize().padding(horizontal=46.dp,vertical=36.dp),verticalArrangement=Arrangement.Bottom) {
            Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(9.dp)) {
                Glyph(if(maps) R.drawable.ic_maps else R.drawable.ic_explore,coral,19.dp)
                Text(if(maps) (if(en) "Maps" else "Kaarten") else "Details",color=coral,fontSize=16.sp)
                Text("·  "+dateLabel(photo.date,en),color=quiet,fontSize=15.sp)
            }
            Spacer(Modifier.height(8.dp))
            Text(photo.posterName(en),color=light,fontSize=32.sp,lineHeight=36.sp)
            Spacer(Modifier.height(10.dp))
            Text(active.description,color=light,fontSize=16.sp,lineHeight=21.sp,minLines=2,maxLines=2)
            Spacer(Modifier.height(8.dp))
            Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(10.dp)) {
                for(item in items) {
                    Action(item.title,Modifier.focusRequester(focus.getValue(item.slug))
                        .onFocusChanged { if(it.isFocused) selected=item.slug },icon=item.icon) { selected=item.slug;full=true }
                }
            }
        }
    }
    LaunchedEffect(Unit) { focus.getValue(active.slug).requestFocus() }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable internal fun RemoteCanvas(asset:String,id:String,mode:String,en:Boolean,foreground:Boolean=true,turns:Int=0,onRotate:()->Unit={},openCapture:((String)->Unit)?=null,leave:(()->Unit)?=null) {
    val context=LocalContext.current
    val page=remember(asset,id,mode,en) {
        if(asset=="observatory.html") return@remember ""
        fun read(name:String)=context.assets.open(name).bufferedReader().use { it.readText() }
        val html=read(asset)
        val scripts=if(asset=="map.html") html.replace("__MAP_MOTION__",read("map-motion.js"))
                    else html.replace("__PHOTO_CAMERA__",read("photo-camera.js"))
        val source=if(asset=="viewing.html") scripts.replace("__VIEWING__",read("viewing.js"))
            .replace("__NIGHT_CHART__",read("night-chart.js")) else scripts
        source.replace("__ROTATION__",turns.toString())
            .replace("__CAPTURE__",Uri.encode(id)).replace("__MAP__",mode).replace("__LANG__",if(en) "en" else "nl")
    }
    var web by remember { mutableStateOf<WebView?>(null) }
    val focus=remember { FocusRequester() }
    val errorFocus=remember { FocusRequester() }
    var loadFailed by remember(asset,id,mode,en) { mutableStateOf(false) }
    var loading by remember(asset,id,mode,en) { mutableStateOf(asset=="observatory.html") }
    val currentForeground by rememberUpdatedState(foreground)
    LaunchedEffect(loadFailed) { if(loadFailed) errorFocus.requestFocus() }
    LaunchedEffect(web,foreground) {
        web?.let { if(foreground) it.onResume() else it.onPause(); it.keepScreenOn=foreground && asset=="viewing.html" }
        if(asset=="viewing.html") web?.evaluateJavascript("window.viewActive?.($foreground)",null)
        if(asset=="observatory.html") web?.evaluateJavascript("window.viewActive?.($foreground)",null)
        if(!foreground && asset=="map.html") web?.evaluateJavascript("window.mapKey?.('pause')",null)
    }
    if(leave!=null) BackHandler {
        val view=web
        if(view==null) leave() else view.evaluateJavascript("window.collectionBack?.() === true") { consumed ->
            if(consumed!="true") leave()
        }
    }
    Box(Modifier.fillMaxSize().background(ink).focusRequester(focus).onPreviewKeyEvent { key ->
        if(loadFailed) return@onPreviewKeyEvent false
        val ev=key.nativeKeyEvent
        val command=when(ev.keyCode) {
            KeyEvent.KEYCODE_DPAD_UP -> "in"
            KeyEvent.KEYCODE_DPAD_DOWN -> "out"
            KeyEvent.KEYCODE_DPAD_LEFT -> "previous"
            KeyEvent.KEYCODE_DPAD_RIGHT -> "next"
            KeyEvent.KEYCODE_DPAD_CENTER,KeyEvent.KEYCODE_ENTER,KeyEvent.KEYCODE_NUMPAD_ENTER -> if(asset=="observatory.html") "discover" else if(asset=="map.html") "toggle" else "select"
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> if(asset in listOf("map.html","viewing.html","observatory.html")) "toggle" else return@onPreviewKeyEvent false
            KeyEvent.KEYCODE_MEDIA_PLAY -> if(asset in listOf("map.html","viewing.html","observatory.html")) "play" else return@onPreviewKeyEvent false
            KeyEvent.KEYCODE_MEDIA_PAUSE -> if(asset in listOf("map.html","viewing.html","observatory.html")) "pause" else return@onPreviewKeyEvent false
            else -> return@onPreviewKeyEvent false
        }
        if(command=="discover") {
            if(ev.action==KeyEvent.ACTION_UP){
                val action=if(ev.eventTime-ev.downTime>=android.view.ViewConfiguration.getLongPressTimeout()) "home" else "select"
                web?.evaluateJavascript("window.mapKey?.('$action')",null)
            }
        } else if(command=="select") {
            if(ev.action==KeyEvent.ACTION_UP){
                val rotate=ev.eventTime-ev.downTime>=android.view.ViewConfiguration.getLongPressTimeout()
                if(rotate)onRotate()
                val action=if(rotate) "rotate" else "reset"
                web?.evaluateJavascript("window.mapKey?.('$action')",null)
            }
        } else if(command=="toggle") {
            if(ev.action==KeyEvent.ACTION_UP) {
                val action=if(ev.eventTime-ev.downTime>=android.view.ViewConfiguration.getLongPressTimeout() && ev.keyCode!=KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE) "reset" else "toggle"
                web?.evaluateJavascript("window.mapKey?.('$action')",null)
            }
        } else if(ev.action==KeyEvent.ACTION_DOWN && (ev.repeatCount==0 || (command in listOf("in","out","previous","next") && ev.repeatCount%4==0)))
            web?.evaluateJavascript("window.mapKey?.('$command')",null)
        true
    }.focusable()) {
        AndroidView(factory={ ctx -> WebView(ctx).apply {
            // WebView treats a wrap-content height as document-driven, even when Compose
            // measures it fullscreen. Give viewport units the actual display height.
            layoutParams=android.view.ViewGroup.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT)
            keepScreenOn=asset=="viewing.html"
            isFocusable=false; isFocusableInTouchMode=false
            setBackgroundColor(android.graphics.Color.rgb(8,15,25))
            settings.javaScriptEnabled=true
            settings.domStorageEnabled=true
            if(asset=="viewing.html") settings.mediaPlaybackRequiresUserGesture=false
            settings.allowFileAccess=false;settings.allowContentAccess=false
            webViewClient=object:WebViewClient() {
                override fun onPageFinished(view:WebView,url:String) {
                    loading=false
                    view.evaluateJavascript("window.viewActive?.($currentForeground)",null)
                    if(!currentForeground && asset=="map.html")view.evaluateJavascript("window.mapKey?.('pause')",null)
                }
                override fun onReceivedError(view:WebView,request:WebResourceRequest,error:WebResourceError) {
                    if(request.isForMainFrame){loading=false;loadFailed=true}
                }
                override fun onReceivedHttpError(view:WebView,request:WebResourceRequest,response:WebResourceResponse) {
                    if(request.isForMainFrame){loading=false;loadFailed=true}
                }
                override fun onReceivedSslError(view:WebView,handler:SslErrorHandler,error:SslError) {
                    handler.cancel();loading=false;loadFailed=true
                }
                override fun shouldOverrideUrlLoading(view:WebView,request:WebResourceRequest):Boolean {
                    val origin=Uri.parse(server);val url=request.url
                    if(openCapture!=null && url.scheme==origin.scheme && url.host==origin.host && url.port==origin.port && url.pathSegments.size==2 && url.pathSegments[0]=="viewer") {
                        val chosen=url.pathSegments[1]
                        if(chosen.matches(Regex("[A-Za-z0-9_~.-]{1,80}")))view.post { openCapture(chosen) }
                    }
                    return true
                }
            }
            if(asset=="observatory.html") {
                val path=if(mode=="calendar" || mode=="planner") "/calendar?tv=1" else "/observatory?tv=1&embed=1&mode=${Uri.encode(mode)}"
                loadUrl("$server$path&capture=${Uri.encode(id)}&lang=${if(en) "en" else "nl"}")
            }
            else loadDataWithBaseURL("$server/",page,"text/html","utf-8",null)
            web=this
        } },modifier=Modifier.fillMaxSize(),onRelease={ it.stopLoading();it.destroy();web=null })
        if(loading)Box(Modifier.fillMaxSize().background(ink),contentAlignment=Alignment.Center) {
            Text(if(en) "Loading view…" else "Weergave laden…",color=quiet,fontSize=16.sp)
        }
        if(loadFailed)Column(Modifier.fillMaxSize().background(ink),horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.Center) {
            Text(if(en) "View unavailable" else "Weergave niet beschikbaar",color=light)
            Spacer(Modifier.height(12.dp))
            Action(if(en) "Try again" else "Opnieuw proberen",Modifier.focusRequester(errorFocus)) {loadFailed=false;loading=true;web?.reload();focus.requestFocus()}
        }
    }
    LaunchedEffect(Unit) { focus.requestFocus() }
}

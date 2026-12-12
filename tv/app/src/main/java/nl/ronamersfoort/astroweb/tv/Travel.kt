package nl.ronamersfoort.astroweb.tv

import android.view.KeyEvent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.*
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.tv.material3.Text
import androidx.compose.ui.platform.LocalContext
import coil.request.ImageRequest
import coil.compose.AsyncImage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

// Interactive journeys and video destinations share the same focus and return path.
private data class DestinationRow(val id:String, val title:Words, val clip:Trip?=null)
private fun Trip.row() = DestinationRow(id,name,this)

private data class Choices(val items: List<Trip> = emptyList(), val busy: Boolean = true, val error: Boolean = false)

@Composable private fun choices(loadKey: String, attempt: Int, fetch: suspend () -> List<Trip>): Choices {
    return produceState(Choices(),loadKey,attempt) {
        value=Choices()
        value=try { Choices(fetch(),busy=false) }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { Choices(busy=false,error=true) }
    }.value
}

@Composable internal fun Travel(p: Photo, en: Boolean, foreground: Boolean, entry:String, leave: () -> Unit) {
    var attempt by remember { mutableIntStateOf(0) }
    val sky=choices(p.id,attempt) { listOfNotNull(skyTrip(p.id)) }
    val solar=p.catalog.uppercase() in setOf("SUN","MOON","MERCURY","VENUS","MARS","JUPITER","SATURN","URANUS","NEPTUNE")
    val hubble=choices(p.id,attempt) { if(p.hasHubble||solar) hubbleTrips(p.id,solar) else emptyList() }
    val extras=remember(p) {
        buildList {
            if("cosmic" in p.explorations) add(DestinationRow("cosmic",Words("Lichtreis","Light journey")))
            if("space" in p.explorations) add(DestinationRow("space",Words("Sterren in 3D","Stars in 3D")))
        }
    }
    var selection by rememberSaveable(p.id) { mutableStateOf(extras.find { it.id==entry }?.id ?: "journey") }
    var watching by rememberSaveable(p.id) { mutableStateOf(entry=="skyjourney" || extras.any { it.id==entry }) }
    val list=sky.items.map { it.row() }+extras+hubble.items.map { it.row() }
    val active=list.find { it.id==selection }
    val fallback=remember { FocusRequester() }
    val requesters=remember(p.id) { mutableMapOf<String,FocusRequester>() }
    for (trip in list) requesters.getOrPut(trip.id) { FocusRequester() }
    val scroll=rememberScrollState()
    if (watching && active!=null) {
        if (active.clip==null) {
            RemoteCanvas("observatory.html",p.id,active.id,en,foreground=foreground,leave={watching=false})
        } else JourneyPlayer(active.clip,en,foreground) { watching=false }
        return
    }
    BackHandler { leave() }
    var focused by remember(watching) { mutableStateOf(false) }
    LaunchedEffect(sky.busy, hubble.busy, watching) {
        if (watching && sky.busy) return@LaunchedEffect
        if (watching && active==null) watching=false
        if (watching || focused || (list.isEmpty() && (sky.busy || hubble.busy))) return@LaunchedEffect
        val initial=list.firstOrNull { it.id==selection } ?: list.firstOrNull()
        (initial?.let { requesters[it.id] } ?: fallback).requestFocus()
    }
    Box(Modifier.fillMaxSize()) {
        NebulaBackdrop(p.poster)
        Row(Modifier.fillMaxSize().padding(horizontal=42.dp,vertical=24.dp),
            horizontalArrangement=Arrangement.spacedBy(30.dp)) {
            Column(Modifier.weight(1f).fillMaxHeight()) {
                Text(p.posterName(en),color=light,fontSize=24.sp)
                Text(dateLabel(p.date,en),color=quiet,fontSize=15.sp)
                Spacer(Modifier.height(12.dp))
                val context=LocalContext.current
                val poster=remember(context,p.poster) { ImageRequest.Builder(context).data(p.poster)
                    .transformations(LandscapePhoto).build() }
                AsyncImage(poster,null,Modifier.weight(1f).fillMaxWidth())
                val caption=when(active?.id) {
                    "cosmic" -> if(en) "Follow the light to Earth." else "Volg het licht naar de aarde."
                    "space" -> if(en) "Explore the distances between stars." else "Ontdek de afstanden tussen sterren."
                    else -> active?.clip?.credit.orEmpty()
                }
                Text(caption,color=quiet,fontSize=13.sp,minLines=3,maxLines=3,overflow=TextOverflow.Ellipsis)
            }
            Column(Modifier.weight(1.7f)) {
                Text(if(en) "Choose a journey" else "Kies een reis",color=light,fontSize=25.sp)
                Spacer(Modifier.height(10.dp))
                Column(Modifier.weight(1f).verticalScroll(scroll),verticalArrangement=Arrangement.spacedBy(5.dp)) {
                    for (trip in list) key(trip.id) {
                        if (trip.id==hubble.items.firstOrNull()?.id) Text(if(solar) (if(en) "Detail journeys" else "Detailreizen") else (if(en) "Archive journeys" else "Archiefreizen"), color=coral,fontSize=17.sp)
                        Action(trip.title.get(en),Modifier.fillMaxWidth().focusRequester(requesters.getValue(trip.id))
                            .onFocusChanged { if(it.isFocused) { selection=trip.id;focused=true } },icon=R.drawable.ic_route) {
                            selection=trip.id;watching=true
                        }
                    }
                    if(sky.busy || hubble.busy) Text(if(en) "Loading destinations…" else "Bestemmingen laden…",color=quiet)
                    if(sky.error || hubble.error) Action(if(en) "Retry destinations" else "Bestemmingen opnieuw laden") { attempt++ }
                    if(!sky.busy && !hubble.busy && list.isEmpty() && !sky.error && !hubble.error)
                        Text(if(en) "No journeys for this capture" else "Geen reizen voor deze opname",color=quiet)
                }
                Spacer(Modifier.height(6.dp))
                Action(if(en) "Back to capture" else "Terug naar opname",Modifier.focusRequester(fallback),icon=R.drawable.ic_back,run=leave)
            }
        }
    }
}

@Composable private fun JourneyPlayer(trip: Trip,en:Boolean,foreground:Boolean,leave:()->Unit) {
    var playing by rememberSaveable(trip.id) { mutableStateOf(true) }
    val manualRotation=trip.id=="journey"
    var turns by rememberSaveable(trip.id) { mutableIntStateOf(0) }
    var hint by remember(trip.id) { mutableStateOf(true) }
    var failed by remember(trip.id) { mutableStateOf(false) }
    val focus=remember { FocusRequester() }
    BackHandler { leave() }
    LaunchedEffect(trip.id,failed,turns) { hint=true; if(failed) return@LaunchedEffect; focus.requestFocus();delay(2500);hint=false }
    Box(Modifier.fillMaxSize().background(androidx.compose.ui.graphics.Color.Black)
        .focusRequester(focus).onPreviewKeyEvent { event ->
            val ev=event.nativeKeyEvent
            if(manualRotation && !failed && ev.keyCode in listOf(KeyEvent.KEYCODE_DPAD_LEFT,KeyEvent.KEYCODE_DPAD_RIGHT)) {
                if(ev.action==KeyEvent.ACTION_UP)turns=(turns+if(ev.keyCode==KeyEvent.KEYCODE_DPAD_RIGHT) 1 else 3)%4
                true
            } else if(!failed && ev.keyCode in listOf(KeyEvent.KEYCODE_DPAD_CENTER,KeyEvent.KEYCODE_ENTER,KeyEvent.KEYCODE_NUMPAD_ENTER,
                    KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,KeyEvent.KEYCODE_MEDIA_PLAY,KeyEvent.KEYCODE_MEDIA_PAUSE)) {
                if(ev.action==KeyEvent.ACTION_UP) playing=when(ev.keyCode) {
                    KeyEvent.KEYCODE_MEDIA_PLAY -> true
                    KeyEvent.KEYCODE_MEDIA_PAUSE -> false
                    else -> !playing
                }
                true
            } else false
        }.focusable(),contentAlignment=Alignment.Center) {
        Movie(trip.url,playing,foreground,en,if(manualRotation) turns else 0,trip.name.get(en),{ playing=it }) { failed=it }
        if(trip.overlayCredit) Text(trip.credit,Modifier.align(Alignment.BottomEnd).padding(horizontal=18.dp,vertical=10.dp)
            .background(ink.copy(alpha=.72f)).padding(3.dp),color=light,fontSize=11.sp,maxLines=2)
        if(!failed && (hint || !playing)) Text(trip.name.get(en)+(if(manualRotation) "   ·   ← → "+(if(en) "Rotate " else "Draai ")+turns*90+"°" else "")+"   ·   "+(if(playing) (if(en) "OK: pause" else "OK: pauze")
            else (if(en) "OK: resume" else "OK: verder")),Modifier.align(Alignment.TopStart).padding(28.dp)
            .background(ink.copy(alpha=.9f)).padding(8.dp),color=light,fontSize=16.sp)
    }
}

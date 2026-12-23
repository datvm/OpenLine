package com.lukevo.openline.ui

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.runtime.toMutableStateList
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.lukevo.openline.sync.OpenLineRepository
import kotlinx.coroutines.delay

sealed interface Route {
    data object Home : Route
    data class Chat(val peer: String) : Route
    data object Voicemail : Route
    data object NewConversation : Route
    data object Settings : Route
    data object Profile : Route
    data object ThisPhone : Route
    data class Admin(val section: AdminSection) : Route

    fun encode(): String = when (this) {
        Home -> "home"
        is Chat -> "chat:$peer"
        Voicemail -> "voicemail"
        NewConversation -> "new"
        Settings -> "settings"
        Profile -> "profile"
        ThisPhone -> "phone"
        is Admin -> "admin:${section.name}"
    }

    companion object {
        fun decode(value: String): Route = when {
            value.startsWith("chat:") -> Chat(value.removePrefix("chat:"))
            value.startsWith("admin:") ->
                AdminSection.entries.firstOrNull { it.name == value.removePrefix("admin:") }?.let(::Admin) ?: Settings
            value == "voicemail" -> Voicemail
            value == "new" -> NewConversation
            value == "settings" -> Settings
            value == "profile" -> Profile
            value == "phone" -> ThisPhone
            else -> Home
        }
    }
}

enum class AdminSection { Provider, Numbers, Owners, Push, Assistant }

class Navigator(private val stack: SnapshotStateList<Route>) {
    val current: Route get() = stack.last()
    val canGoBack: Boolean get() = stack.size > 1

    fun push(route: Route) {
        stack.add(route)
    }

    /** Swap the top entry, so Back from a new thread returns to the inbox, not the number form. */
    fun replace(route: Route) {
        stack[stack.lastIndex] = route
    }

    fun back() {
        if (stack.size > 1) stack.removeAt(stack.lastIndex)
    }

    fun home() {
        stack.clear()
        stack.add(Route.Home)
    }
}

private val StackSaver = listSaver<SnapshotStateList<Route>, String>(
    save = { stack -> stack.map { it.encode() } },
    restore = { saved -> saved.map(Route::decode).ifEmpty { listOf(Route.Home) }.toMutableStateList() },
)

@Composable
fun AppRoot(repo: OpenLineRepository, openRoute: String?, onRouteOpened: () -> Unit) {
    val me by repo.me.collectAsStateWithLifecycle()
    val banner by repo.banner.collectAsStateWithLifecycle()
    val unreachable by repo.unreachable.collectAsStateWithLifecycle()
    val c = Ol.colors

    MicrophonePrompt()
    ContactNamesSync()

    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(lifecycle, me?.email) {
        if (me == null) return@LaunchedEffect
        repo.loadNumbers()
        repo.syncOnce()
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                delay(2_500)
                // RingService already polls while this phone uses the persistent listener.
                if (!repo.session.listeningEnabled || repo.session.androidWakePush) repo.syncOnce()
            }
        }
    }

    val stack = rememberSaveable(saver = StackSaver) { mutableListOf<Route>(Route.Home).toMutableStateList() }
    val nav = remember(stack) { Navigator(stack) }
    BackHandler(enabled = me != null && nav.canGoBack) { nav.back() }
    LaunchedEffect(me == null) { if (me == null) nav.home() }
    LaunchedEffect(openRoute, me != null) {
        if (openRoute == null || me == null) return@LaunchedEffect
        nav.home()
        val route = Route.decode(openRoute)
        if (route != Route.Home) nav.push(route)
        onRouteOpened()
    }

    Column(
        Modifier
            .fillMaxSize()
            .background(c.bg)
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        val profile = me
        when {
            profile == null && repo.session.hasAccess() && banner == null && !unreachable -> Splash()
            profile == null -> SignInScreen(repo)
            else -> {
                CallChrome(repo)
                Box(Modifier.weight(1f)) {
                    when (val route = nav.current) {
                        Route.Home -> HomeScreen(repo, nav)
                        is Route.Chat -> ConversationScreen(repo, route.peer, nav)
                        Route.Voicemail -> VoicemailScreen(repo, nav)
                        Route.NewConversation -> NewConversationScreen(repo, nav)
                        Route.Settings -> SettingsScreen(repo, nav)
                        Route.Profile -> ProfileScreen(repo, nav)
                        Route.ThisPhone -> ThisPhoneScreen(repo, nav)
                        is Route.Admin -> AdminScreen(repo, route.section, nav)
                    }
                }
            }
        }
    }
}

@Composable
private fun Splash() {
    Column(
        Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        BrandMark(size = 56.dp)
        Spacer(Modifier.height(20.dp))
        CircularProgressIndicator(Modifier.size(22.dp), color = Ol.colors.accent, strokeWidth = 2.dp)
    }
}

@Composable
private fun MicrophonePrompt() {
    val context = LocalContext.current
    var showMicDialog by remember { mutableStateOf(false) }
    val mic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        showMicDialog = !granted
    }
    val notifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    LaunchedEffect(Unit) {
        if (Build.VERSION.SDK_INT >= 33) notifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        if (!hasMicrophone(context)) mic.launch(Manifest.permission.RECORD_AUDIO)
    }
    if (!showMicDialog) return
    AlertDialog(
        onDismissRequest = { showMicDialog = false },
        containerColor = Ol.colors.bg,
        title = { Text("Allow the microphone", color = Ol.colors.text) },
        text = { Text("OpenLine needs the microphone so this phone can take incoming calls.", color = Ol.colors.muted) },
        confirmButton = {
            TextButton(
                onClick = {
                    if (hasMicrophone(context)) {
                        showMicDialog = false
                        return@TextButton
                    }
                    val activity = context as? Activity
                    if (activity?.shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO) == true) {
                        mic.launch(Manifest.permission.RECORD_AUDIO)
                    } else {
                        SystemSettings.appDetails(context)
                    }
                },
            ) { Text("Set up", color = Ol.colors.accent) }
        },
        dismissButton = {
            TextButton(onClick = { showMicDialog = false }) { Text("Not now", color = Ol.colors.muted) }
        },
    )
}

private fun hasMicrophone(context: android.content.Context): Boolean =
    ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

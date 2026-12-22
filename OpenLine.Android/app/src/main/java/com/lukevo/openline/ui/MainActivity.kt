package com.lukevo.openline.ui

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.lukevo.openline.OpenLineApp
import com.lukevo.openline.data.AppLogin
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private var openRoute by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val repository = (application as OpenLineApp).repository
        handleAuthIntent(intent)
        if (savedInstanceState == null) handleRouteIntent(intent)
        setContent {
            OpenLineTheme {
                AppRoot(repository, openRoute, onRouteOpened = { openRoute = null })
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleAuthIntent(intent)
        handleRouteIntent(intent)
    }

    private fun handleRouteIntent(intent: Intent?) {
        intent?.getStringExtra(EXTRA_ROUTE)?.let { openRoute = it }
    }

    private fun handleAuthIntent(intent: Intent?) {
        val data = intent?.data ?: return
        if (!AppLogin.isCallback(data)) return
        val repository = (application as OpenLineApp).repository
        repository.scope.launch { repository.completePasskeyLogin(data) }
    }

    companion object {
        const val EXTRA_ROUTE = "com.lukevo.openline.extra.ROUTE"
    }
}

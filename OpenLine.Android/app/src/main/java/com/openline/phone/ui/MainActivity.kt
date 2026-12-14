package com.openline.phone.ui

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.openline.phone.OpenLineApp
import com.openline.phone.data.AppLogin
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val repository = (application as OpenLineApp).repository
        handleAuthIntent(intent)
        setContent {
            OpenLineTheme {
                AppRoot(repository)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleAuthIntent(intent)
    }

    private fun handleAuthIntent(intent: Intent?) {
        val data = intent?.data ?: return
        if (!AppLogin.isCallback(data)) return
        val repository = (application as OpenLineApp).repository
        repository.scope.launch { repository.completePasskeyLogin(data) }
    }
}

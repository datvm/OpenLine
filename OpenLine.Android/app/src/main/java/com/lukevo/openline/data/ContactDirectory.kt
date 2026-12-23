package com.lukevo.openline.data

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.ContactsContract.CommonDataKinds.Phone
import androidx.core.content.ContextCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext

/** Read-only view of the phone's contacts. Names stay in memory and are never sent to the Worker. */
object ContactDirectory {
    private val _names = MutableStateFlow(ContactNames.Empty)
    val names: StateFlow<ContactNames> = _names

    fun hasPermission(context: Context): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED

    suspend fun refresh(context: Context) {
        val app = context.applicationContext
        _names.value = if (hasPermission(app)) {
            withContext(Dispatchers.IO) { runCatching { ContactNames.of(read(app)) }.getOrDefault(ContactNames.Empty) }
        } else {
            ContactNames.Empty
        }
    }

    private fun read(context: Context): List<ContactNumber> {
        val columns = arrayOf(Phone.DISPLAY_NAME, Phone.NUMBER, Phone.NORMALIZED_NUMBER)
        val rows = mutableListOf<ContactNumber>()
        context.contentResolver.query(Phone.CONTENT_URI, columns, null, null, "${Phone.CONTACT_ID} ASC")?.use { cursor ->
            while (cursor.moveToNext()) {
                rows += ContactNumber(cursor.getString(0), cursor.getString(1), cursor.getString(2))
            }
        }
        return rows
    }
}

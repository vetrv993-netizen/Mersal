package com.mersal.bridge

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class TokenStore(context: Context) {
    private val prefs = context.getSharedPreferences("mersal_bridge_store", Context.MODE_PRIVATE)

    companion object {
        private const val KEY_ALIAS = "mersal_bridge_token_key"
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"

        private const val PREF_SERVER_URL = "server_url"
        private const val PREF_WS_URL = "ws_url"
        private const val PREF_DEVICE_ID = "device_id"
        private const val PREF_ENC_TOKEN = "enc_device_token"
        private const val PREF_ENC_IV = "enc_device_iv"
        private const val PREF_SIM_NUMBER = "sim_number"
    }

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = ks.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry
        if (existing != null) return existing.secretKey

        val keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        keyGen.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return keyGen.generateKey()
    }

    fun savePairing(
        serverUrl: String,
        wsUrl: String,
        deviceId: String,
        deviceToken: String,
        simNumber: String
    ) {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val encrypted = cipher.doFinal(deviceToken.toByteArray(Charsets.UTF_8))

        prefs.edit()
            .putString(PREF_SERVER_URL, serverUrl.trim().trimEnd('/'))
            .putString(PREF_WS_URL, wsUrl.trim())
            .putString(PREF_DEVICE_ID, deviceId)
            .putString(PREF_ENC_TOKEN, Base64.encodeToString(encrypted, Base64.NO_WRAP))
            .putString(PREF_ENC_IV, Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
            .putString(PREF_SIM_NUMBER, simNumber.trim())
            .apply()
    }

    fun getServerUrl(): String = prefs.getString(PREF_SERVER_URL, "") ?: ""

    fun getWsUrl(): String = prefs.getString(PREF_WS_URL, "") ?: ""

    fun getDeviceId(): String = prefs.getString(PREF_DEVICE_ID, "") ?: ""

    fun getSimNumber(): String = prefs.getString(PREF_SIM_NUMBER, "") ?: ""

    fun getDeviceToken(): String? {
        val encB64 = prefs.getString(PREF_ENC_TOKEN, null) ?: return null
        val ivB64 = prefs.getString(PREF_ENC_IV, null) ?: return null
        return try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            val iv = Base64.decode(ivB64, Base64.NO_WRAP)
            val enc = Base64.decode(encB64, Base64.NO_WRAP)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
            String(cipher.doFinal(enc), Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    fun isPaired(): Boolean = !getDeviceToken().isNullOrBlank() && getWsUrl().isNotBlank()

    fun clearPairing() {
        prefs.edit()
            .remove(PREF_WS_URL)
            .remove(PREF_DEVICE_ID)
            .remove(PREF_ENC_TOKEN)
            .remove(PREF_ENC_IV)
            .apply()
    }
}

package com.unpassoallavolta.app

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * Dedicated persistent store for medicine reminder schedules, SÌ/NO dose confirmations,
 * duplicate-delivery guards, and idempotent synchronization with the WebView/localStorage diary.
 *
 * Uses synchronous SharedPreferences commits for response mutations so confirmations tapped
 * from notifications while the app is closed are immediately durable on disk.
 */
object MedicineReminderStore {
    private const val PREFS_NAME = "un_passo_medicine_store_v1"
    private const val KEY_CONFIG_JSON = "config_json"
    private const val KEY_RESPONSES_JSON = "responses_json"
    private const val KEY_DELIVERED_JSON = "delivered_json"
    private const val KEY_ACTIVE_NOTIFS_JSON = "active_notifs_json"
    private const val KEY_LAST_CHANNEL_ID = "last_channel_id"

    private const val RESPONSE_RETENTION_DAYS = 30L
    private const val DELIVERED_RETENTION_MILLIS = 7L * 24L * 60L * 60L * 1000L

    private val lock = Any()

    private fun prefs(context: Context): SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun saveConfig(context: Context, config: MedicineScheduleConfig, zoneId: ZoneId = ZoneId.systemDefault()) {
        val fallbackDate = MedicineReminderEngine.formatDate(LocalDate.now(zoneId))
        val clean = config.sanitized(fallbackDate)
        synchronized(lock) {
            prefs(context).edit()
                .putString(KEY_CONFIG_JSON, configToJson(clean).toString())
                .commit()
        }
    }

    fun loadConfig(context: Context, zoneId: ZoneId = ZoneId.systemDefault()): MedicineScheduleConfig {
        val fallbackDate = MedicineReminderEngine.formatDate(LocalDate.now(zoneId))
        val raw = synchronized(lock) { prefs(context).getString(KEY_CONFIG_JSON, null) }
        return if (raw.isNullOrBlank()) {
            MedicineScheduleConfig(anchorDate = fallbackDate).sanitized(fallbackDate)
        } else {
            configFromJsonString(raw, fallbackDate, context)
        }
    }

    fun updateRingtone(context: Context, ringtoneUri: String, ringtoneTitle: String): MedicineScheduleConfig {
        synchronized(lock) {
            val current = loadConfig(context)
            val updated = current.copy(
                ringtoneUri = ringtoneUri,
                ringtoneTitle = ringtoneTitle
            )
            saveConfig(context, updated)
            return updated
        }
    }

    fun recordResponse(
        context: Context,
        dateKey: String,
        doseIndex: Int,
        status: MedicineDoseStatus,
        source: String,
        respondedAtMillis: Long = System.currentTimeMillis(),
        scheduledAtMillis: Long = 0L,
        syncedToJs: Boolean = false,
        zoneId: ZoneId = ZoneId.systemDefault()
    ): DoseResponseRecord? {
        synchronized(lock) {
            val all = loadResponsesInternal(context, zoneId).toMutableMap()
            val key = MedicineReminderEngine.buildDoseKey(dateKey, doseIndex)
            if (status == MedicineDoseStatus.NONE) {
                all.remove(key)
                saveResponsesInternal(context, all)
                return null
            }
            val incoming = DoseResponseRecord(
                id = "${dateKey}#${doseIndex}#${status.wireValue}",
                dateKey = dateKey,
                doseIndex = doseIndex,
                status = status,
                source = source,
                respondedAtMillis = respondedAtMillis,
                scheduledAtMillis = scheduledAtMillis,
                syncedToJs = syncedToJs
            )
            val merged = MedicineReminderEngine.applyResponseIdempotent(all, incoming)
            saveResponsesInternal(context, merged)
            return merged[key]
        }
    }

    /**
     * Merges today's manual dose states pushed from JS into the native store without overwriting
     * any unsynced notification confirmations that have not yet reached JS.
     */
    fun mergeManualStatesFromJs(
        context: Context,
        dateKey: String,
        statesByDoseIndex: Map<Int, MedicineDoseStatus>,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        synchronized(lock) {
            val all = loadResponsesInternal(context, zoneId).toMutableMap()
            for ((doseIndex, status) in statesByDoseIndex) {
                val key = MedicineReminderEngine.buildDoseKey(dateKey, doseIndex)
                val existing = all[key]
                // Never overwrite an unsynced notification confirmation waiting to be synced to JS
                if (existing != null && !existing.syncedToJs && existing.source == "notification") {
                    continue
                }
                if (status == MedicineDoseStatus.NONE) {
                    if (existing != null && existing.syncedToJs) {
                        all.remove(key)
                    }
                } else {
                    val rec = DoseResponseRecord(
                        id = "${dateKey}#${doseIndex}#${status.wireValue}",
                        dateKey = dateKey,
                        doseIndex = doseIndex,
                        status = status,
                        source = "manual",
                        respondedAtMillis = nowMillis,
                        scheduledAtMillis = existing?.scheduledAtMillis ?: 0L,
                        syncedToJs = true
                    )
                    all[key] = rec
                }
            }
            saveResponsesInternal(context, all)
        }
    }

    fun getAllResponses(context: Context, zoneId: ZoneId = ZoneId.systemDefault()): Map<String, DoseResponseRecord> {
        synchronized(lock) {
            return loadResponsesInternal(context, zoneId)
        }
    }

    fun getAnsweredDoseKeys(context: Context, zoneId: ZoneId = ZoneId.systemDefault()): Set<String> {
        synchronized(lock) {
            return loadResponsesInternal(context, zoneId)
                .filterValues { it.status == MedicineDoseStatus.YES || it.status == MedicineDoseStatus.NO }
                .keys
        }
    }

    fun getPendingSyncRecords(context: Context, zoneId: ZoneId = ZoneId.systemDefault()): List<DoseResponseRecord> {
        synchronized(lock) {
            val all = loadResponsesInternal(context, zoneId)
            return MedicineReminderEngine.getPendingSyncRecords(all)
        }
    }

    fun markSynced(context: Context, ids: Collection<String>, zoneId: ZoneId = ZoneId.systemDefault()) {
        if (ids.isEmpty()) return
        val idSet = ids.toSet()
        synchronized(lock) {
            val all = loadResponsesInternal(context, zoneId).toMutableMap()
            var changed = false
            for ((k, rec) in all.entries) {
                if (idSet.contains(rec.id) || idSet.contains(rec.doseKey)) {
                    if (!rec.syncedToJs) {
                        all[k] = rec.copy(syncedToJs = true)
                        changed = true
                    }
                }
            }
            if (changed) {
                saveResponsesInternal(context, all)
            }
        }
    }

    fun getDeliveredOccurrenceKeys(context: Context, nowMillis: Long = System.currentTimeMillis()): Set<String> {
        synchronized(lock) {
            return loadDeliveredInternal(context, nowMillis).keys
        }
    }

    fun markOccurrenceDelivered(
        context: Context,
        occurrenceKey: String,
        deliveredAtMillis: Long = System.currentTimeMillis()
    ) {
        synchronized(lock) {
            val map = loadDeliveredInternal(context, deliveredAtMillis).toMutableMap()
            map[occurrenceKey] = deliveredAtMillis
            val obj = JSONObject()
            map.forEach { (k, ts) -> obj.put(k, ts) }
            prefs(context).edit().putString(KEY_DELIVERED_JSON, obj.toString()).commit()
        }
    }

    fun trackActiveNotification(context: Context, doseKey: String, notifId: Int) {
        synchronized(lock) {
            val map = loadActiveNotifsInternal(context).toMutableMap()
            map[doseKey] = notifId
            saveActiveNotifsInternal(context, map)
        }
    }

    fun consumeActiveNotificationId(context: Context, doseKey: String): Int? {
        synchronized(lock) {
            val map = loadActiveNotifsInternal(context).toMutableMap()
            val removed = map.remove(doseKey)
            if (removed != null) {
                saveActiveNotifsInternal(context, map)
            }
            return removed
        }
    }

    fun getAllActiveNotificationIds(context: Context): Map<String, Int> {
        synchronized(lock) {
            return loadActiveNotifsInternal(context)
        }
    }

    fun clearAllActiveNotifications(context: Context) {
        synchronized(lock) {
            saveActiveNotifsInternal(context, emptyMap())
        }
    }

    fun getLastChannelId(context: Context): String? {
        synchronized(lock) {
            return prefs(context).getString(KEY_LAST_CHANNEL_ID, null)
        }
    }

    fun setLastChannelId(context: Context, channelId: String) {
        synchronized(lock) {
            prefs(context).edit().putString(KEY_LAST_CHANNEL_ID, channelId).commit()
        }
    }

    private fun loadResponsesInternal(context: Context, zoneId: ZoneId): Map<String, DoseResponseRecord> {
        val raw = prefs(context).getString(KEY_RESPONSES_JSON, null) ?: return emptyMap()
        val parsed = responsesFromJsonString(raw)
        val cutoff = LocalDate.now(zoneId).minusDays(RESPONSE_RETENTION_DAYS)
        return parsed.filterValues { rec ->
            val d = MedicineReminderEngine.parseDateOrNull(rec.dateKey)
            d == null || !d.isBefore(cutoff)
        }
    }

    private fun saveResponsesInternal(context: Context, map: Map<String, DoseResponseRecord>) {
        prefs(context).edit()
            .putString(KEY_RESPONSES_JSON, responsesToJson(map).toString())
            .commit()
    }

    private fun loadDeliveredInternal(context: Context, nowMillis: Long): Map<String, Long> {
        val raw = prefs(context).getString(KEY_DELIVERED_JSON, null) ?: return emptyMap()
        val result = mutableMapOf<String, Long>()
        try {
            val obj = JSONObject(raw)
            val cutoff = nowMillis - DELIVERED_RETENTION_MILLIS
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val ts = obj.optLong(k, 0L)
                if (ts >= cutoff) {
                    result[k] = ts
                }
            }
        } catch (_: Exception) {
        }
        return result
    }

    private fun loadActiveNotifsInternal(context: Context): Map<String, Int> {
        val raw = prefs(context).getString(KEY_ACTIVE_NOTIFS_JSON, null) ?: return emptyMap()
        val result = mutableMapOf<String, Int>()
        try {
            val obj = JSONObject(raw)
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val id = obj.optInt(k, -1)
                if (id >= 0) result[k] = id
            }
        } catch (_: Exception) {
        }
        return result
    }

    private fun saveActiveNotifsInternal(context: Context, map: Map<String, Int>) {
        val obj = JSONObject()
        map.forEach { (k, v) -> obj.put(k, v) }
        prefs(context).edit().putString(KEY_ACTIVE_NOTIFS_JSON, obj.toString()).commit()
    }

    // ---- Pure JSON Serialization Helpers (JVM Unit-Testable) ----

    fun configToJson(config: MedicineScheduleConfig): JSONObject {
        val weekdaysArr = JSONArray()
        config.weekdays.forEach { weekdaysArr.put(it) }
        val doseTimesArr = JSONArray()
        config.doseTimes.forEach { doseTimesArr.put(it) }

        return JSONObject().apply {
            put("enabled", config.enabled)
            put("remindersEnabled", config.remindersEnabled)
            put("mode", config.mode.wireValue)
            put("weekdays", weekdaysArr)
            put("dosesPerDay", config.dosesPerDay)
            put("anchorDate", config.anchorDate)
            put("reminderTime", config.reminderTime)
            put("doseTimes", doseTimesArr)
            put("soundEnabled", config.soundEnabled)
            put("vibrationEnabled", config.vibrationEnabled)
            put("ringtoneUri", config.ringtoneUri)
            put("ringtoneTitle", config.ringtoneTitle)
        }
    }

    fun configFromJsonString(
        jsonStr: String,
        fallbackAnchorDate: String,
        context: Context? = null
    ): MedicineScheduleConfig {
        return try {
            val obj = JSONObject(jsonStr)
            val weekdays = mutableListOf<Int>()
            val wkArr = obj.optJSONArray("weekdays")
            if (wkArr != null) {
                for (i in 0 until wkArr.length()) {
                    weekdays.add(wkArr.optInt(i, -1))
                }
            }
            val doseTimes = mutableListOf<String>()
            val dtArr = obj.optJSONArray("doseTimes")
            if (dtArr != null) {
                for (i in 0 until dtArr.length()) {
                    doseTimes.add(dtArr.optString(i, ""))
                }
            }
            MedicineScheduleConfig(
                enabled = obj.optBoolean("enabled", true),
                remindersEnabled = obj.optBoolean("remindersEnabled", true),
                mode = MedicineMode.fromWire(obj.optString("mode", "daily")),
                weekdays = weekdays,
                dosesPerDay = obj.optInt("dosesPerDay", 2),
                anchorDate = obj.optString("anchorDate", fallbackAnchorDate),
                reminderTime = obj.optString("reminderTime", "08:30"),
                doseTimes = doseTimes,
                soundEnabled = obj.optBoolean("soundEnabled", true),
                vibrationEnabled = obj.optBoolean("vibrationEnabled", true),
                ringtoneUri = obj.optString("ringtoneUri", ""),
                ringtoneTitle = obj.optString("ringtoneTitle", "")
            ).sanitized(fallbackAnchorDate)
        } catch (ex: Exception) {
            MedDebugLog.e(context, "STORE_CONFIG_PARSE_ERROR fallbackDefault=08:30", ex)
            MedicineScheduleConfig(anchorDate = fallbackAnchorDate).sanitized(fallbackAnchorDate)
        }
    }

    fun responsesToJson(map: Map<String, DoseResponseRecord>): JSONObject {
        val obj = JSONObject()
        map.forEach { (key, rec) ->
            obj.put(key, recordToJson(rec))
        }
        return obj
    }

    fun recordToJson(rec: DoseResponseRecord): JSONObject {
        return JSONObject().apply {
            put("id", rec.id)
            put("dateKey", rec.dateKey)
            put("doseIndex", rec.doseIndex)
            put("status", rec.status.wireValue)
            put("source", rec.source)
            put("respondedAtMillis", rec.respondedAtMillis)
            put("scheduledAtMillis", rec.scheduledAtMillis)
            put("syncedToJs", rec.syncedToJs)
        }
    }

    fun pendingRecordsToJsonArray(records: List<DoseResponseRecord>): JSONArray {
        val arr = JSONArray()
        records.forEach { arr.put(recordToJson(it)) }
        return arr
    }

    fun responsesFromJsonString(jsonStr: String): Map<String, DoseResponseRecord> {
        val result = mutableMapOf<String, DoseResponseRecord>()
        try {
            val obj = JSONObject(jsonStr)
            val keys = obj.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val item = obj.optJSONObject(key) ?: continue
                val dateKey = item.optString("dateKey", "")
                val doseIndex = item.optInt("doseIndex", -1)
                val status = MedicineDoseStatus.fromWire(item.optString("status", ""))
                if (dateKey.isBlank() || doseIndex < 0 || status == MedicineDoseStatus.NONE) continue
                val rec = DoseResponseRecord(
                    id = item.optString("id", "${dateKey}#${doseIndex}#${status.wireValue}"),
                    dateKey = dateKey,
                    doseIndex = doseIndex,
                    status = status,
                    source = item.optString("source", "notification"),
                    respondedAtMillis = item.optLong("respondedAtMillis", 0L),
                    scheduledAtMillis = item.optLong("scheduledAtMillis", 0L),
                    syncedToJs = item.optBoolean("syncedToJs", false)
                )
                result[rec.doseKey] = rec
            }
        } catch (_: Exception) {
        }
        return result
    }

    fun parseManualStatesJson(
        jsonStr: String?,
        context: Context? = null
    ): Pair<String, Map<Int, MedicineDoseStatus>>? {
        if (jsonStr.isNullOrBlank()) return null
        return try {
            val obj = JSONObject(jsonStr)
            val dateKey = obj.optString("dateKey", "")
            if (MedicineReminderEngine.parseDateOrNull(dateKey) == null) return null
            val statesObj = obj.optJSONObject("states") ?: JSONObject()
            val map = mutableMapOf<Int, MedicineDoseStatus>()
            val keys = statesObj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val idx = k.toIntOrNull() ?: continue
                if (idx in 0..3) {
                    val v = if (statesObj.isNull(k)) "none" else statesObj.optString(k, "none")
                    map[idx] = MedicineDoseStatus.fromWire(v)
                }
            }
            dateKey to map
        } catch (ex: Exception) {
            MedDebugLog.e(context, "STORE_STATES_PARSE_ERROR", ex)
            null
        }
    }

    fun parseTodayDateKey(nowMillis: Long, zoneId: ZoneId = ZoneId.systemDefault()): String {
        return MedicineReminderEngine.formatDate(Instant.ofEpochMilli(nowMillis).atZone(zoneId).toLocalDate())
    }
}

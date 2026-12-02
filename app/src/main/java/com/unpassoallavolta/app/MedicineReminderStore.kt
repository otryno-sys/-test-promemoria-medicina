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

    private const val KEY_THERAPIES_V2_JSON = "therapies_v2_json"
    private const val KEY_RESPONSES_V2_JSON = "responses_v2_json"
    private const val KEY_DELIVERED_V2_JSON = "delivered_v2_json"
    private const val KEY_ACTIVE_NOTIFS_V2_JSON = "active_notifs_v2_json"
    private const val KEY_MIGRATION_V2_DONE = "migration_v2_done"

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
            ensureMigratedToV2Locked(context, ZoneId.systemDefault())
            val currentV2 = loadTherapiesV2Locked(context, ZoneId.systemDefault())
            val updatedV2 = currentV2.copy(
                audio = currentV2.audio.copy(
                    ringtoneUri = ringtoneUri,
                    ringtoneTitle = ringtoneTitle
                )
            )
            saveTherapiesV2Locked(context, updatedV2, ZoneId.systemDefault())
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

    // ---- Multi-Medicine v2 Store & Idempotent Non-Destructive Migration ----

    /**
     * Ensures any legacy v1 schedule, responses (including unsynced notification confirmations
     * with syncedToJs == false), delivered occurrences, and active notification IDs are migrated
     * into v2 storage under [MedicineReminderEngine.LEGACY_MED_ID] without deleting legacy keys.
     */
    fun ensureMigratedToV2(context: Context, zoneId: ZoneId = ZoneId.systemDefault()) {
        synchronized(lock) {
            ensureMigratedToV2Locked(context, zoneId)
        }
    }

    private fun ensureMigratedToV2Locked(context: Context, zoneId: ZoneId) {
        val sp = prefs(context)
        val fallbackDate = MedicineReminderEngine.formatDate(LocalDate.now(zoneId))
        val rawV2 = sp.getString(KEY_THERAPIES_V2_JSON, null)
        val rawLegacyCfg = sp.getString(KEY_CONFIG_JSON, null)
        var migratedAnything = false

        if (rawV2.isNullOrBlank() && !rawLegacyCfg.isNullOrBlank()) {
            val legacyCfg = configFromJsonString(rawLegacyCfg, fallbackDate, context)
            val migratedCfg = MedicineReminderEngine.migrateLegacyConfigToV2(legacyCfg, fallbackDate)
            sp.edit()
                .putString(KEY_THERAPIES_V2_JSON, therapiesToJsonV2(migratedCfg).toString())
                .commit()
            migratedAnything = true
        }

        // Migrate legacy responses, delivered occurrence keys, and active notification IDs ONCE
        if (!sp.getBoolean(KEY_MIGRATION_V2_DONE, false)) {
            val legacyResponses = loadResponsesInternal(context, zoneId)
            if (legacyResponses.isNotEmpty()) {
                val currentV2 = loadResponsesV2Locked(context, zoneId)
                val merged = MedicineReminderEngine.migrateLegacyResponsesToV2(legacyResponses, currentV2)
                if (merged != currentV2) {
                    saveResponsesV2Locked(context, merged)
                    migratedAnything = true
                }
            }

            val nowMs = System.currentTimeMillis()
            val legacyDelivered = loadDeliveredInternal(context, nowMs)
            if (legacyDelivered.isNotEmpty()) {
                val curDeliveredV2 = loadDeliveredV2Locked(context, nowMs).toMutableMap()
                var delChanged = false
                legacyDelivered.forEach { (oldKey, ts) ->
                    val parts = oldKey.split("#")
                    if (parts.size == 3) {
                        val doseIdx = parts[1].toIntOrNull()
                        val schedMs = parts[2].toLongOrNull()
                        if (doseIdx != null && schedMs != null) {
                            val newKey = MedicineReminderEngine.buildOccurrenceKeyV2(
                                parts[0],
                                MedicineReminderEngine.LEGACY_MED_ID,
                                doseIdx,
                                schedMs
                            )
                            if (!curDeliveredV2.containsKey(newKey)) {
                                curDeliveredV2[newKey] = ts
                                delChanged = true
                            }
                        }
                    }
                }
                if (delChanged) {
                    saveDeliveredV2Locked(context, curDeliveredV2)
                    migratedAnything = true
                }
            }

            val legacyActive = loadActiveNotifsInternal(context)
            if (legacyActive.isNotEmpty()) {
                val curActiveV2 = loadActiveNotifInfoV2Locked(context).toMutableMap()
                var actChanged = false
                legacyActive.forEach { (oldKey, notifId) ->
                    val parts = oldKey.split("#")
                    if (parts.size == 2) {
                        val doseIdx = parts[1].toIntOrNull()
                        if (doseIdx != null) {
                            val newKey = MedicineReminderEngine.buildDoseKeyV2(
                                parts[0],
                                MedicineReminderEngine.LEGACY_MED_ID,
                                doseIdx
                            )
                            if (!curActiveV2.containsKey(newKey)) {
                                curActiveV2[newKey] = ActiveNotificationInfoV2(notifId = notifId)
                                actChanged = true
                            }
                        }
                    }
                }
                if (actChanged) {
                    saveActiveNotifInfoV2Locked(context, curActiveV2)
                    migratedAnything = true
                }
            }

            sp.edit().putBoolean(KEY_MIGRATION_V2_DONE, true).commit()
            if (migratedAnything) {
                MedDebugLog.d(context, "STORE_V2_MIGRATION_OK legacyResponses=${legacyResponses.size}")
            }
        }
    }

    data class ActiveNotificationInfoV2(
        val notifId: Int,
        val scheduledAtMillis: Long = 0L,
        val medSlot: Int = -1
    )

    fun hasV2TherapiesSaved(context: Context): Boolean {
        synchronized(lock) {
            return !prefs(context).getString(KEY_THERAPIES_V2_JSON, null).isNullOrBlank()
        }
    }

    fun saveTherapiesV2(
        context: Context,
        config: MedicineTherapiesConfig,
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        synchronized(lock) {
            saveTherapiesV2Locked(context, config, zoneId)
        }
    }

    private fun saveTherapiesV2Locked(
        context: Context,
        config: MedicineTherapiesConfig,
        zoneId: ZoneId
    ) {
        val fallbackDate = MedicineReminderEngine.formatDate(LocalDate.now(zoneId))
        val clean = config.sanitized(fallbackDate)
        prefs(context).edit()
            .putString(KEY_THERAPIES_V2_JSON, therapiesToJsonV2(clean).toString())
            .commit()
    }

    fun loadTherapiesV2(
        context: Context,
        zoneId: ZoneId = ZoneId.systemDefault()
    ): MedicineTherapiesConfig {
        synchronized(lock) {
            ensureMigratedToV2Locked(context, zoneId)
            return loadTherapiesV2Locked(context, zoneId)
        }
    }

    private fun loadTherapiesV2Locked(
        context: Context,
        zoneId: ZoneId
    ): MedicineTherapiesConfig {
        val fallbackDate = MedicineReminderEngine.formatDate(LocalDate.now(zoneId))
        val raw = prefs(context).getString(KEY_THERAPIES_V2_JSON, null)
        return if (raw.isNullOrBlank()) {
            MedicineTherapiesConfig(version = 2, enabled = false, medicines = emptyList()).sanitized(fallbackDate)
        } else {
            therapiesFromJsonStringV2(raw, fallbackDate, context)
        }
    }

    fun recordResponseV2(
        context: Context,
        dateKey: String,
        medId: String,
        doseIndex: Int,
        status: MedicineDoseStatus,
        source: String,
        respondedAtMillis: Long = System.currentTimeMillis(),
        scheduledAtMillis: Long = 0L,
        syncedToJs: Boolean = false,
        zoneId: ZoneId = ZoneId.systemDefault()
    ): DoseResponseRecordV2? {
        synchronized(lock) {
            ensureMigratedToV2Locked(context, zoneId)
            val all = loadResponsesV2Locked(context, zoneId).toMutableMap()
            val key = MedicineReminderEngine.buildDoseKeyV2(dateKey, medId, doseIndex)
            if (status == MedicineDoseStatus.NONE) {
                all.remove(key)
                saveResponsesV2Locked(context, all)
                // Also remove matching legacy v1 shadow key so cleared migrated doses never resurface
                if (medId == MedicineReminderEngine.LEGACY_MED_ID) {
                    val legacyAll = loadResponsesInternal(context, zoneId).toMutableMap()
                    val legacyKey = MedicineReminderEngine.buildDoseKey(dateKey, doseIndex)
                    if (legacyAll.remove(legacyKey) != null) {
                        saveResponsesInternal(context, legacyAll)
                    }
                }
                return null
            }
            val incoming = DoseResponseRecordV2(
                id = "${dateKey}|${medId}|${doseIndex}|${status.wireValue}",
                dateKey = dateKey,
                medId = medId,
                doseIndex = doseIndex,
                status = status,
                source = source,
                respondedAtMillis = respondedAtMillis,
                scheduledAtMillis = scheduledAtMillis,
                syncedToJs = syncedToJs
            )
            val merged = MedicineReminderEngine.applyResponseIdempotentV2(all, incoming)
            saveResponsesV2Locked(context, merged)
            return merged[key]
        }
    }

    /**
     * Pure JVM-testable merge of manual JS states into native v2 responses.
     * STRICTLY refuses to overwrite any unsynced notification confirmation
     * (`!existing.syncedToJs && existing.source == "notification"`).
     */
    fun mergeManualStatesPureV2(
        existingMap: Map<String, DoseResponseRecordV2>,
        dateKey: String,
        statesByMedId: Map<String, Map<Int, MedicineDoseStatus>>,
        nowMillis: Long
    ): Map<String, DoseResponseRecordV2> {
        val all = existingMap.toMutableMap()
        for ((medId, dosesMap) in statesByMedId) {
            for ((doseIndex, status) in dosesMap) {
                val key = MedicineReminderEngine.buildDoseKeyV2(dateKey, medId, doseIndex)
                val existing = all[key]
                // Never overwrite an unsynced notification confirmation waiting to reach JS
                if (existing != null && !existing.syncedToJs && existing.source == "notification") {
                    continue
                }
                if (status == MedicineDoseStatus.NONE) {
                    if (existing != null && existing.syncedToJs) {
                        all.remove(key)
                    }
                } else {
                    all[key] = DoseResponseRecordV2(
                        id = "${dateKey}|${medId}|${doseIndex}|${status.wireValue}",
                        dateKey = dateKey,
                        medId = medId,
                        doseIndex = doseIndex,
                        status = status,
                        source = "manual",
                        respondedAtMillis = nowMillis,
                        scheduledAtMillis = existing?.scheduledAtMillis ?: 0L,
                        syncedToJs = true
                    )
                }
            }
        }
        return all
    }

    fun mergeManualStatesFromJsV2(
        context: Context,
        dateKey: String,
        statesByMedId: Map<String, Map<Int, MedicineDoseStatus>>,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        synchronized(lock) {
            ensureMigratedToV2Locked(context, zoneId)
            val current = loadResponsesV2Locked(context, zoneId)
            val merged = mergeManualStatesPureV2(current, dateKey, statesByMedId, nowMillis)
            saveResponsesV2Locked(context, merged)
            val legacyDoses = statesByMedId[MedicineReminderEngine.LEGACY_MED_ID]
            if (legacyDoses != null && legacyDoses.values.any { it == MedicineDoseStatus.NONE }) {
                val legacyAll = loadResponsesInternal(context, zoneId).toMutableMap()
                var legacyChanged = false
                legacyDoses.forEach { (idx, st) ->
                    if (st == MedicineDoseStatus.NONE) {
                        val lKey = MedicineReminderEngine.buildDoseKey(dateKey, idx)
                        if (legacyAll.remove(lKey) != null) legacyChanged = true
                    }
                }
                if (legacyChanged) saveResponsesInternal(context, legacyAll)
            }
        }
    }

    fun getAllResponsesV2(
        context: Context,
        zoneId: ZoneId = ZoneId.systemDefault()
    ): Map<String, DoseResponseRecordV2> {
        synchronized(lock) {
            ensureMigratedToV2Locked(context, zoneId)
            return loadResponsesV2Locked(context, zoneId)
        }
    }

    fun getAnsweredDoseKeysV2(
        context: Context,
        zoneId: ZoneId = ZoneId.systemDefault()
    ): Set<String> {
        synchronized(lock) {
            ensureMigratedToV2Locked(context, zoneId)
            return loadResponsesV2Locked(context, zoneId)
                .filterValues { it.status == MedicineDoseStatus.YES || it.status == MedicineDoseStatus.NO }
                .keys
        }
    }

    fun getPendingSyncRecordsV2(
        context: Context,
        zoneId: ZoneId = ZoneId.systemDefault()
    ): List<DoseResponseRecordV2> {
        synchronized(lock) {
            ensureMigratedToV2Locked(context, zoneId)
            val all = loadResponsesV2Locked(context, zoneId)
            return MedicineReminderEngine.getPendingSyncRecordsV2(all)
        }
    }

    fun markSyncedV2(
        context: Context,
        ids: Collection<String>,
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        if (ids.isEmpty()) return
        val idSet = ids.toSet()
        synchronized(lock) {
            ensureMigratedToV2Locked(context, zoneId)
            val all = loadResponsesV2Locked(context, zoneId).toMutableMap()
            var changed = false
            val syncedLegacyDoseKeys = mutableSetOf<String>()
            for ((k, rec) in all.entries) {
                if (idSet.contains(rec.id) || idSet.contains(rec.doseKey)) {
                    if (!rec.syncedToJs) {
                        all[k] = rec.copy(syncedToJs = true)
                        changed = true
                    }
                    if (rec.medId == MedicineReminderEngine.LEGACY_MED_ID) {
                        syncedLegacyDoseKeys.add(MedicineReminderEngine.buildDoseKey(rec.dateKey, rec.doseIndex))
                    }
                }
            }
            if (changed) {
                saveResponsesV2Locked(context, all)
            }
            // Also mark matching legacy v1 responses synced so they can never resurface
            if (syncedLegacyDoseKeys.isNotEmpty() || idSet.any { it.contains("#") }) {
                val legacyAll = loadResponsesInternal(context, zoneId).toMutableMap()
                var legacyChanged = false
                for ((lk, lrec) in legacyAll.entries) {
                    if (syncedLegacyDoseKeys.contains(lrec.doseKey) || idSet.contains(lrec.id) || idSet.contains(lrec.doseKey)) {
                        if (!lrec.syncedToJs) {
                            legacyAll[lk] = lrec.copy(syncedToJs = true)
                            legacyChanged = true
                        }
                    }
                }
                if (legacyChanged) {
                    saveResponsesInternal(context, legacyAll)
                }
            }
        }
    }

    fun getDeliveredOccurrenceKeysV2(
        context: Context,
        nowMillis: Long = System.currentTimeMillis()
    ): Set<String> {
        synchronized(lock) {
            ensureMigratedToV2Locked(context, ZoneId.systemDefault())
            return loadDeliveredV2Locked(context, nowMillis).keys
        }
    }

    fun markOccurrenceDeliveredV2(
        context: Context,
        occurrenceKey: String,
        deliveredAtMillis: Long = System.currentTimeMillis()
    ) {
        synchronized(lock) {
            val map = loadDeliveredV2Locked(context, deliveredAtMillis).toMutableMap()
            map[occurrenceKey] = deliveredAtMillis
            saveDeliveredV2Locked(context, map)
        }
    }

    fun trackActiveNotificationV2(
        context: Context,
        doseKey: String,
        notifId: Int,
        scheduledAtMillis: Long = 0L,
        medSlot: Int = -1
    ) {
        synchronized(lock) {
            val map = loadActiveNotifInfoV2Locked(context).toMutableMap()
            map[doseKey] = ActiveNotificationInfoV2(
                notifId = notifId,
                scheduledAtMillis = scheduledAtMillis,
                medSlot = medSlot
            )
            saveActiveNotifInfoV2Locked(context, map)
        }
    }

    fun consumeActiveNotificationIdV2(context: Context, doseKey: String): Int? {
        synchronized(lock) {
            val map = loadActiveNotifInfoV2Locked(context).toMutableMap()
            val removed = map.remove(doseKey)
            if (removed != null) {
                saveActiveNotifInfoV2Locked(context, map)
            }
            return removed?.notifId
        }
    }

    fun getAllActiveNotificationIdsV2(context: Context): Map<String, Int> {
        synchronized(lock) {
            return loadActiveNotifInfoV2Locked(context).mapValues { it.value.notifId }
        }
    }

    fun getAllActiveNotificationInfoV2(context: Context): Map<String, ActiveNotificationInfoV2> {
        synchronized(lock) {
            return loadActiveNotifInfoV2Locked(context)
        }
    }

    fun clearAllActiveNotificationsV2(context: Context) {
        synchronized(lock) {
            saveActiveNotifInfoV2Locked(context, emptyMap())
        }
    }

    /**
     * Pure JVM-testable retention filter: keeps recent responses AND strictly preserves
     * any unsynced confirmation (`!rec.syncedToJs`) regardless of age so offline confirmations
     * are never silently dropped before reaching JS.
     */
    fun retainResponsesV2Pure(
        parsed: Map<String, DoseResponseRecordV2>,
        today: LocalDate
    ): Map<String, DoseResponseRecordV2> {
        val cutoff = today.minusDays(RESPONSE_RETENTION_DAYS)
        return parsed.filterValues { rec ->
            if (!rec.syncedToJs) return@filterValues true
            val d = MedicineReminderEngine.parseDateOrNull(rec.dateKey)
            d == null || !d.isBefore(cutoff)
        }
    }

    private fun loadResponsesV2Locked(
        context: Context,
        zoneId: ZoneId
    ): Map<String, DoseResponseRecordV2> {
        val raw = prefs(context).getString(KEY_RESPONSES_V2_JSON, null) ?: return emptyMap()
        val parsed = responsesFromJsonStringV2(raw)
        return retainResponsesV2Pure(parsed, LocalDate.now(zoneId))
    }

    private fun saveResponsesV2Locked(
        context: Context,
        map: Map<String, DoseResponseRecordV2>
    ) {
        prefs(context).edit()
            .putString(KEY_RESPONSES_V2_JSON, responsesToJsonV2(map).toString())
            .commit()
    }

    private fun loadDeliveredV2Locked(context: Context, nowMillis: Long): Map<String, Long> {
        val raw = prefs(context).getString(KEY_DELIVERED_V2_JSON, null) ?: return emptyMap()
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

    private fun saveDeliveredV2Locked(context: Context, map: Map<String, Long>) {
        val obj = JSONObject()
        map.forEach { (k, ts) -> obj.put(k, ts) }
        prefs(context).edit().putString(KEY_DELIVERED_V2_JSON, obj.toString()).commit()
    }

    private fun loadActiveNotifInfoV2Locked(context: Context): Map<String, ActiveNotificationInfoV2> {
        val raw = prefs(context).getString(KEY_ACTIVE_NOTIFS_V2_JSON, null) ?: return emptyMap()
        val result = mutableMapOf<String, ActiveNotificationInfoV2>()
        try {
            val obj = JSONObject(raw)
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val childObj = obj.optJSONObject(k)
                if (childObj != null) {
                    val id = childObj.optInt("notifId", -1)
                    if (id >= 0) {
                        result[k] = ActiveNotificationInfoV2(
                            notifId = id,
                            scheduledAtMillis = childObj.optLong("scheduledAtMillis", 0L),
                            medSlot = childObj.optInt("medSlot", -1)
                        )
                    }
                } else {
                    val id = obj.optInt(k, -1)
                    if (id >= 0) {
                        result[k] = ActiveNotificationInfoV2(notifId = id)
                    }
                }
            }
        } catch (_: Exception) {
        }
        return result
    }

    private fun saveActiveNotifInfoV2Locked(context: Context, map: Map<String, ActiveNotificationInfoV2>) {
        val obj = JSONObject()
        map.forEach { (k, info) ->
            val child = JSONObject().apply {
                put("notifId", info.notifId)
                put("scheduledAtMillis", info.scheduledAtMillis)
                put("medSlot", info.medSlot)
            }
            obj.put(k, child)
        }
        prefs(context).edit().putString(KEY_ACTIVE_NOTIFS_V2_JSON, obj.toString()).commit()
    }

    // ---- Pure v2 JSON Serialization Helpers (JVM Unit-Testable) ----

    fun therapiesToJsonV2(config: MedicineTherapiesConfig): JSONObject {
        val audioObj = JSONObject().apply {
            put("soundEnabled", config.audio.soundEnabled)
            put("vibrationEnabled", config.audio.vibrationEnabled)
            put("ringtoneUri", config.audio.ringtoneUri)
            put("ringtoneTitle", config.audio.ringtoneTitle)
        }
        val medsArr = JSONArray()
        config.medicines.forEach { med ->
            val wkArr = JSONArray()
            med.weekdays.forEach { wkArr.put(it) }
            val dtArr = JSONArray()
            med.doseTimes.forEach { dtArr.put(it) }
            val medObj = JSONObject().apply {
                put("id", med.id)
                put("slotIndex", med.slotIndex)
                put("name", med.name)
                put("status", med.status.wireValue)
                put("remindersEnabled", med.remindersEnabled)
                put("recurrence", med.recurrence.wireValue)
                put("weekdays", wkArr)
                put("anchorDate", med.anchorDate)
                put("doseTimes", dtArr)
                put("createdAt", med.createdAt)
                put("prescribedConfirmed", med.prescribedConfirmed)
            }
            medsArr.put(medObj)
        }
        return JSONObject().apply {
            put("version", 2)
            put("enabled", config.enabled)
            put("audio", audioObj)
            put("medicines", medsArr)
        }
    }

    fun parseTherapiesFromJsonStringV2OrNull(
        jsonStr: String,
        fallbackAnchorDate: String,
        context: Context? = null
    ): MedicineTherapiesConfig? {
        return try {
            val obj = JSONObject(jsonStr)
            val audioObj = obj.optJSONObject("audio")
            val audio = MedicineAudioConfig(
                soundEnabled = if (audioObj != null) audioObj.optBoolean("soundEnabled", true) else obj.optBoolean("soundEnabled", true),
                vibrationEnabled = if (audioObj != null) audioObj.optBoolean("vibrationEnabled", true) else obj.optBoolean("vibrationEnabled", true),
                ringtoneUri = if (audioObj != null) audioObj.optString("ringtoneUri", "") else obj.optString("ringtoneUri", ""),
                ringtoneTitle = if (audioObj != null) audioObj.optString("ringtoneTitle", "") else obj.optString("ringtoneTitle", "")
            )
            val meds = mutableListOf<MedicineTherapyItem>()
            val medsArr = obj.optJSONArray("medicines")
            if (medsArr != null) {
                for (i in 0 until medsArr.length()) {
                    val mObj = medsArr.optJSONObject(i) ?: continue
                    val weekdays = mutableListOf<Int>()
                    val wkArr = mObj.optJSONArray("weekdays")
                    if (wkArr != null) {
                        for (j in 0 until wkArr.length()) {
                            weekdays.add(wkArr.optInt(j, -1))
                        }
                    }
                    val doseTimes = mutableListOf<String>()
                    val dtArr = mObj.optJSONArray("doseTimes")
                    if (dtArr != null) {
                        for (j in 0 until dtArr.length()) {
                            doseTimes.add(dtArr.optString(j, ""))
                        }
                    }
                    meds.add(
                        MedicineTherapyItem(
                            id = mObj.optString("id", "med_${i + 1}"),
                            slotIndex = mObj.optInt("slotIndex", -1),
                            name = mObj.optString("name", "Medicinale"),
                            status = MedicineStatus.fromWire(mObj.optString("status", "active")),
                            remindersEnabled = mObj.optBoolean("remindersEnabled", true),
                            recurrence = MedicineRecurrence.fromWire(mObj.optString("recurrence", "weekdays")),
                            weekdays = weekdays,
                            anchorDate = mObj.optString("anchorDate", fallbackAnchorDate),
                            doseTimes = doseTimes,
                            createdAt = mObj.optString("createdAt", fallbackAnchorDate),
                            prescribedConfirmed = mObj.optBoolean("prescribedConfirmed", false)
                        )
                    )
                }
            }
            MedicineTherapiesConfig(
                version = 2,
                enabled = obj.optBoolean("enabled", true),
                audio = audio,
                medicines = meds
            ).sanitized(fallbackAnchorDate)
        } catch (ex: Exception) {
            MedDebugLog.e(context, "STORE_THERAPIES_V2_PARSE_ERROR", ex)
            null
        }
    }

    fun therapiesFromJsonStringV2(
        jsonStr: String,
        fallbackAnchorDate: String,
        context: Context? = null
    ): MedicineTherapiesConfig {
        return parseTherapiesFromJsonStringV2OrNull(jsonStr, fallbackAnchorDate, context)
            ?: MedicineTherapiesConfig(version = 2, enabled = false, medicines = emptyList()).sanitized(fallbackAnchorDate)
    }

    fun recordToJsonV2(rec: DoseResponseRecordV2): JSONObject {
        return JSONObject().apply {
            put("id", rec.id)
            put("dateKey", rec.dateKey)
            put("medId", rec.medId)
            put("doseIndex", rec.doseIndex)
            put("status", rec.status.wireValue)
            put("source", rec.source)
            put("respondedAtMillis", rec.respondedAtMillis)
            put("scheduledAtMillis", rec.scheduledAtMillis)
            put("syncedToJs", rec.syncedToJs)
        }
    }

    fun responsesToJsonV2(map: Map<String, DoseResponseRecordV2>): JSONObject {
        val obj = JSONObject()
        map.forEach { (key, rec) ->
            obj.put(key, recordToJsonV2(rec))
        }
        return obj
    }

    fun pendingRecordsToJsonArrayV2(records: List<DoseResponseRecordV2>): JSONArray {
        val arr = JSONArray()
        records.forEach { arr.put(recordToJsonV2(it)) }
        return arr
    }

    fun responsesFromJsonStringV2(jsonStr: String): Map<String, DoseResponseRecordV2> {
        val result = mutableMapOf<String, DoseResponseRecordV2>()
        try {
            val obj = JSONObject(jsonStr)
            val keys = obj.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val item = obj.optJSONObject(key) ?: continue
                val dateKey = item.optString("dateKey", "")
                val medId = MedicineReminderEngine.sanitizeMedicineId(
                    item.optString("medId", ""),
                    MedicineReminderEngine.LEGACY_MED_ID
                )
                val doseIndex = item.optInt("doseIndex", -1)
                val status = MedicineDoseStatus.fromWire(item.optString("status", ""))
                if (dateKey.isBlank() || doseIndex !in 0 until MedicineReminderEngine.MAX_DOSES_PER_MEDICINE || status == MedicineDoseStatus.NONE) {
                    continue
                }
                val rec = DoseResponseRecordV2(
                    id = item.optString("id", "${dateKey}|${medId}|${doseIndex}|${status.wireValue}"),
                    dateKey = dateKey,
                    medId = medId,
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

    fun parseManualStatesJsonV2(
        jsonStr: String?,
        context: Context? = null
    ): Pair<String, Map<String, Map<Int, MedicineDoseStatus>>>? {
        if (jsonStr.isNullOrBlank()) return null
        return try {
            val obj = JSONObject(jsonStr)
            val dateKey = obj.optString("dateKey", "")
            if (MedicineReminderEngine.parseDateOrNull(dateKey) == null) return null
            val byMedObj = obj.optJSONObject("statesByMed") ?: JSONObject()
            val out = mutableMapOf<String, Map<Int, MedicineDoseStatus>>()
            val medKeys = byMedObj.keys()
            while (medKeys.hasNext()) {
                val rawMedId = medKeys.next()
                val cleanMedId = MedicineReminderEngine.sanitizeMedicineId(rawMedId, "")
                if (cleanMedId.isBlank()) continue
                val dosesObj = byMedObj.optJSONObject(rawMedId) ?: continue
                val doseMap = mutableMapOf<Int, MedicineDoseStatus>()
                val dKeys = dosesObj.keys()
                while (dKeys.hasNext()) {
                    val dk = dKeys.next()
                    val idx = dk.toIntOrNull() ?: continue
                    if (idx in 0 until MedicineReminderEngine.MAX_DOSES_PER_MEDICINE) {
                        val v = if (dosesObj.isNull(dk)) "none" else dosesObj.optString(dk, "none")
                        doseMap[idx] = MedicineDoseStatus.fromWire(v)
                    }
                }
                out[cleanMedId] = doseMap
            }
            dateKey to out
        } catch (ex: Exception) {
            MedDebugLog.e(context, "STORE_STATES_V2_PARSE_ERROR", ex)
            null
        }
    }
}


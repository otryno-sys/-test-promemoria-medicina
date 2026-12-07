package com.unpassoallavolta.app

import java.util.Locale

/**
 * Centralized 5-language catalog (IT, EN, ES, FR, DE) for all Android native UI,
 * notifications, alarms, channels, dialogs, and system prompts.
 *
 * Resolution rules:
 * - Manual preference in SUPPORTED_LANGS always overrides device locale.
 * - "auto" (or unset/unknown) detects the device locale language code.
 * - Any unsupported device language falls back deterministically to Italian ("it").
 */
object NativeStrings {
    const val PREF_AUTO = "auto"
    const val FALLBACK_LANG = "it"
    val SUPPORTED_LANGS: Set<String> = linkedSetOf("it", "en", "es", "fr", "de")

    fun normalizePreference(raw: String?): String {
        val clean = raw?.trim()?.lowercase(Locale.ROOT).orEmpty()
        if (clean == PREF_AUTO || clean.isEmpty()) return PREF_AUTO
        val short = clean.substringBefore('-').substringBefore('_')
        return if (SUPPORTED_LANGS.contains(short)) short else PREF_AUTO
    }

    fun resolveEffectiveLanguage(pref: String?, deviceLocale: Locale = Locale.getDefault()): String {
        val normPref = normalizePreference(pref)
        if (normPref != PREF_AUTO && SUPPORTED_LANGS.contains(normPref)) {
            return normPref
        }
        val sysLang = deviceLocale.language.trim().lowercase(Locale.ROOT)
        return if (SUPPORTED_LANGS.contains(sysLang)) sysLang else FALLBACK_LANG
    }

    fun localeForLang(lang: String): Locale = when (normalizeLang(lang)) {
        "en" -> Locale.UK
        "es" -> Locale("es", "ES")
        "fr" -> Locale.FRANCE
        "de" -> Locale.GERMANY
        else -> Locale.ITALY
    }

    private fun normalizeLang(lang: String?): String {
        val clean = lang?.trim()?.lowercase(Locale.ROOT)?.substringBefore('-')?.substringBefore('_').orEmpty()
        return if (SUPPORTED_LANGS.contains(clean)) clean else FALLBACK_LANG
    }

    // --- Morning Alarm Fallback Phrases (8 per language) ---
    fun fallbackMorningPhrases(lang: String): List<String> = when (normalizeLang(lang)) {
        "en" -> listOf(
            "Good morning! Today is a new page: write it calmly.",
            "A new day is waiting. Start with a deep breath.",
            "No need to rush: just take the first small step.",
            "The sun rose for you too. Have a good day!",
            "One thing at a time: that's how a day is built.",
            "May today bring at least one small moment of peace.",
            "Today, allow yourself to go at your own pace.",
            "May it be a day that is gentle with you. Good morning!"
        )
        "es" -> listOf(
            "¡Buenos días! Hoy es una página nueva: escríbela con calma.",
            "Te espera un nuevo día. Empieza con una respiración profunda.",
            "No hace falta correr: basta con dar el primer pequeño paso.",
            "El sol salió también para ti. ¡Que tengas un buen día!",
            "Una cosa a la vez: así se construye un día.",
            "Que hoy te traiga al menos un pequeño momento de calma.",
            "Hoy permítete avanzar a tu propio ritmo.",
            "Que sea un día amable contigo. ¡Buenos días!"
        )
        "fr" -> listOf(
            "Bonjour ! Aujourd'hui est une nouvelle page : écris-la avec calme.",
            "Une nouvelle journée t'attend. Commence par une grande respiration.",
            "Inutile de courir : il suffit de faire le premier petit pas.",
            "Le soleil s'est levé pour toi aussi. Bonne journée !",
            "Une chose à la fois : c'est ainsi qu'on construit une journée.",
            "Puisse cette journée t'apporter au moins un petit moment de paix.",
            "Aujourd'hui, accorde-toi d'avancer à ton propre rythme.",
            "Que cette journée soit douce avec toi. Bonjour !"
        )
        "de" -> listOf(
            "Guten Morgen! Heute ist eine neue Seite: Schreib sie in Ruhe.",
            "Ein neuer Tag wartet. Beginne mit einem tiefen Atemzug.",
            "Kein Grund zur Eile: Mach einfach den ersten kleinen Schritt.",
            "Die Sonne ist auch für dich aufgegangen. Einen schönen Tag!",
            "Eins nach dem anderen: So entsteht ein guter Tag.",
            "Möge der heutige Tag mindestens einen kleinen Moment der Ruhe bringen.",
            "Erlaube dir heute, in deinem eigenen Tempo zu gehen.",
            "Möge dieser Tag freundlich zu dir sein. Guten Morgen!"
        )
        else -> listOf(
            "Buongiorno! Oggi è una pagina nuova: scrivila con calma.",
            "Un nuovo giorno ti aspetta. Parti con un respiro profondo.",
            "Non serve correre: basta fare il primo piccolo passo.",
            "Il sole è sorto anche per te. Buona giornata!",
            "Fai una cosa alla volta: la giornata si costruisce così.",
            "Che oggi porti anche solo un piccolo momento di serenità.",
            "Oggi concediti di andare al tuo ritmo.",
            "Che sia una giornata gentile con te. Buongiorno!"
        )
    }

    // --- Notification Channels ---
    fun alarmChannelName(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Morning Alarm"
        "es" -> "Despertador de la mañana"
        "fr" -> "Réveil du matin"
        "de" -> "Morgenwecker"
        else -> "Sveglia Buongiorno"
    }

    fun alarmChannelDesc(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Gentle morning alarm for Un Passo Alla Volta"
        "es" -> "Despertador suave de la mañana para Un Passo Alla Volta"
        "fr" -> "Réveil doux du matin pour Un Passo Alla Volta"
        "de" -> "Sanfter Morgenwecker für Un Passo Alla Volta"
        else -> "Sveglia dolce mattutina di Un Passo Alla Volta"
    }

    fun moodChannelName(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Mood Reminders"
        "es" -> "Recordatorios de estado de ánimo"
        "fr" -> "Rappels d'humeur"
        "de" -> "Stimmungserinnerungen"
        else -> "Promemoria Umore"
    }

    fun moodChannelDesc(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Gentle reminders to note how you feel"
        "es" -> "Recordatorios suaves para anotar cómo te sientes"
        "fr" -> "Rappels doux pour noter comment tu te sens"
        "de" -> "Sanfte Erinnerungen, um festzuhalten, wie du dich fühlst"
        else -> "Promemoria gentili per annotare come ti senti"
    }

    fun medicineChannelName(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Medicine Reminders"
        "es" -> "Recordatorios de medicamentos"
        "fr" -> "Rappels de médicaments"
        "de" -> "Medikamentenerinnerungen"
        else -> "Promemoria Medicinali"
    }

    fun medicineChannelDesc(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Medication reminders with Taken / Not taken confirmation"
        "es" -> "Recordatorios de medicamentos con confirmación Tomada / No tomada"
        "fr" -> "Rappels de médicaments avec confirmation Pris / Non pris"
        "de" -> "Medikamentenerinnerungen mit Bestätigung Eingenommen / Nicht eingenommen"
        else -> "Promemoria terapie con conferma Assunta / Non assunta"
    }

    // --- Morning Alarm Notification & Lockscreen Activity ---
    fun morningGreeting(lang: String, userName: String): String {
        val clean = userName.trim()
        return when (normalizeLang(lang)) {
            "en" -> if (clean.isNotEmpty()) "Good morning, $clean!" else "Good morning!"
            "es" -> if (clean.isNotEmpty()) "¡Buenos días, $clean!" else "¡Buenos días!"
            "fr" -> if (clean.isNotEmpty()) "Bonjour, $clean !" else "Bonjour !"
            "de" -> if (clean.isNotEmpty()) "Guten Morgen, $clean!" else "Guten Morgen!"
            else -> if (clean.isNotEmpty()) "Buongiorno, $clean!" else "Buongiorno!"
        }
    }

    fun morningNotifBody(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Tap to turn off the alarm and read today's thought."
        "es" -> "Toca para apagar la alarma y leer el pensamiento de hoy."
        "fr" -> "Touche pour arrêter le réveil et lire la pensée du jour."
        "de" -> "Tippe, um den Wecker auszuschalten und den Gedanken des Tages zu lesen."
        else -> "Tocca per spegnere la sveglia e leggere il pensiero di oggi."
    }

    fun turnOffAlarm(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Turn off alarm"
        "es" -> "Apagar alarma"
        "fr" -> "Arrêter le réveil"
        "de" -> "Wecker ausschalten"
        else -> "Spegni sveglia"
    }

    fun morningAlarmBadge(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "☀️  MORNING ALARM"
        "es" -> "☀️  DESPERTADOR"
        "fr" -> "☀️  RÉVEIL DU MATIN"
        "de" -> "☀️  MORGENWECKER"
        else -> "☀️  SVEGLIA BUONGIORNO"
    }

    fun thoughtForToday(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Thought for today"
        "es" -> "Pensamiento de hoy"
        "fr" -> "Pensée du jour"
        "de" -> "Gedanke für heute"
        else -> "Frase del giorno"
    }

    fun morningPrivacyHint(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Turning off the alarm closes this screen. Your diary remains protected."
        "es" -> "Al apagar la alarma se cierra esta pantalla. Tu diario sigue protegido."
        "fr" -> "Arrêter le réveil ferme cet écran. Ton journal reste protégé."
        "de" -> "Durch Ausschalten des Weckers wird dieser Bildschirm geschlossen. Dein Tagebuch bleibt geschützt."
        else -> "Spegnendo la sveglia questa schermata si chiude. Il tuo diario resta protetto."
    }

    // --- Mood Notifications (Morning, Afternoon, Evening) ---
    fun moodMorningTitle(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "A gentle thought for you"
        "es" -> "Un pequeño pensamiento para ti"
        "fr" -> "Une douce pensée pour toi"
        "de" -> "Ein kleiner Gedanke für dich"
        else -> "Un piccolo pensiero per te"
    }

    fun moodMorningBody(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "How are you feeling this morning? Tap if you feel like noting it down."
        "es" -> "¿Cómo te sientes esta mañana? Toca si te apetece anotarlo."
        "fr" -> "Comment te sens-tu ce matin ? Touche si tu as envie de le noter."
        "de" -> "Wie fühlst du dich heute Morgen? Tippe, wenn du es notieren möchtest."
        else -> "Come ti senti questa mattina? Tocca se ti va di annotarlo."
    }

    fun moodAfternoonTitle(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Afternoon pause"
        "es" -> "Pausa de la tarde"
        "fr" -> "Pause de l'après-midi"
        "de" -> "Nachmittagspause"
        else -> "Pausa pomeriggio"
    }

    fun moodAfternoonBody(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "How is your afternoon going? A gentle check-in with no rush."
        "es" -> "¿Cómo va tu tarde? Un pequeño registro sin prisas."
        "fr" -> "Comment se passe ton après-midi ? Un petit point sans te presser."
        "de" -> "Wie läuft dein Nachmittag? Ein kurzer Check-in ohne Eile."
        else -> "Come sta andando il pomeriggio? Un piccolo check senza fretta."
    }

    fun moodEveningTitle(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Before sleep"
        "es" -> "Antes de dormir"
        "fr" -> "Avant de dormir"
        "de" -> "Vor dem Schlafen"
        else -> "Prima di dormire"
    }

    fun moodEveningBody(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "How are you feeling tonight? Jot down a thought before resting."
        "es" -> "¿Cómo te sientes esta noche? Anota un pensamiento antes de descansar."
        "fr" -> "Comment te sens-tu ce soir ? Note une pensée avant de te reposer."
        "de" -> "Wie fühlst du dich heute Abend? Notiere einen Gedanken vor dem Ausruhen."
        else -> "Come ti senti stasera? Annota un pensiero prima di riposare."
    }

    // --- Medicine Notifications (v1 & v2) ---
    fun medicineReminderTitle(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Medicine reminder"
        "es" -> "Recordatorio de medicamento"
        "fr" -> "Rappel de médicament"
        "de" -> "Medikamentenerinnerung"
        else -> "Promemoria medicina"
    }

    fun medicineUnlockToConfirm(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Unlock to confirm your dose"
        "es" -> "Desbloquea para confirmar tu dosis"
        "fr" -> "Déverrouille pour confirmer ta dose"
        "de" -> "Entsperren, um deine Dosis zu bestätigen"
        else -> "Sblocca per confermare la dose"
    }

    fun medicineDoseTitleV1(lang: String, doseNumber: Int, totalDoses: Int, timeHHMM: String): String {
        val base = medicineReminderTitle(lang)
        if (totalDoses <= 1) return "$base ($timeHHMM)"
        val doseWord = when (normalizeLang(lang)) {
            "es" -> "Dosis"
            "de" -> "Dosis"
            else -> "Dose"
        }
        return "$base · $doseWord $doseNumber ($timeHHMM)"
    }

    fun medicineDoseTitleV2(lang: String, medName: String, doseNumber: Int, totalDoses: Int, timeHHMM: String): String {
        if (totalDoses <= 1) return "$medName ($timeHHMM)"
        val doseWord = when (normalizeLang(lang)) {
            "es" -> "Dosis"
            "de" -> "Dosis"
            else -> "Dose"
        }
        return "$medName · $doseWord $doseNumber ($timeHHMM)"
    }

    fun medicineDoseBodyV1(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Did you take this dose? Choose YES or NO (valid for 30 minutes)."
        "es" -> "¿Has tomado esta dosis? Elige SÍ o NO (válido durante 30 minutos)."
        "fr" -> "As-tu pris cette dose ? Choisis OUI ou NON (valable 30 minutes)."
        "de" -> "Hast du diese Dosis eingenommen? Wähle JA oder NEIN (30 Minuten gültig)."
        else -> "Hai assunto questa dose? Scegli SÌ o NO (valido per 30 minuti)."
    }

    fun medicineDoseBodyV2(lang: String, medName: String): String = when (normalizeLang(lang)) {
        "en" -> "Time for $medName. Confirm Taken or Not taken (valid for 30 minutes)."
        "es" -> "Hora de $medName. Confirma Tomada o No tomada (válido durante 30 minutos)."
        "fr" -> "C'est l'heure de $medName. Confirme Pris ou Non pris (valable 30 minutes)."
        "de" -> "Zeit für $medName. Bestätige Eingenommen oder Nicht eingenommen (30 Minuten gültig)."
        else -> "È l'ora di $medName. Conferma Assunta o Non assunta (valido per 30 minuti)."
    }

    fun actionYes(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "YES"
        "es" -> "SÍ"
        "fr" -> "OUI"
        "de" -> "JA"
        else -> "SÌ"
    }

    fun actionNo(lang: String): String = when (normalizeLang(lang)) {
        "fr" -> "NON"
        "de" -> "NEIN"
        else -> "NO"
    }

    fun actionTaken(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Taken"
        "es" -> "Tomada"
        "fr" -> "Pris"
        "de" -> "Eingenommen"
        else -> "Assunta"
    }

    fun actionNotTaken(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Not taken"
        "es" -> "No tomada"
        "fr" -> "Non pris"
        "de" -> "Nicht eingenommen"
        else -> "Non assunta"
    }

    // --- MainActivity: Choosers, Biometrics, Ringtone, Play Billing ---
    fun selectFile(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Select file"
        "es" -> "Seleccionar archivo"
        "fr" -> "Sélectionner un fichier"
        "de" -> "Datei auswählen"
        else -> "Seleziona file"
    }

    fun shareTitle(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Share"
        "es" -> "Compartir"
        "fr" -> "Partager"
        "de" -> "Teilen"
        else -> "Condividi"
    }

    fun saveOrShare(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Save or share"
        "es" -> "Guardar o compartir"
        "fr" -> "Enregistrer ou partager"
        "de" -> "Speichern oder teilen"
        else -> "Salva o condividi"
    }

    fun ringtoneDefaultNamed(lang: String, title: String): String = when (normalizeLang(lang)) {
        "en" -> "Default ($title)"
        "es" -> "Predeterminado ($title)"
        "fr" -> "Par défaut ($title)"
        "de" -> "Standard ($title)"
        else -> "Predefinita ($title)"
    }

    fun ringtoneSystemDefault(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "System default"
        "es" -> "Predeterminado del sistema"
        "fr" -> "Sonnerie par défaut du système"
        "de" -> "Systemstandard"
        else -> "Predefinita di sistema"
    }

    fun ringtoneCustom(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Custom ringtone"
        "es" -> "Tono personalizado"
        "fr" -> "Sonnerie personnalisée"
        "de" -> "Benutzerdefinierter Klingelton"
        else -> "Suoneria personalizzata"
    }

    fun ringtonePickerTitle(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Medicine reminder ringtone"
        "es" -> "Tono de recordatorio de medicamentos"
        "fr" -> "Sonnerie des rappels de médicaments"
        "de" -> "Klingelton für Medikamentenerinnerungen"
        else -> "Suoneria promemoria medicinali"
    }

    fun biometricTitle(lang: String, enroll: Boolean): String = when (normalizeLang(lang)) {
        "en" -> if (enroll) "Enable fingerprint or face" else "Protected space"
        "es" -> if (enroll) "Activar huella o rostro" else "Espacio protegido"
        "fr" -> if (enroll) "Activer empreinte ou visage" else "Espace protégé"
        "de" -> if (enroll) "Fingerabdruck oder Gesicht aktivieren" else "Geschützter Bereich"
        else -> if (enroll) "Attiva impronta o volto" else "Spazio protetto"
    }

    fun biometricSubtitle(lang: String, enroll: Boolean): String = when (normalizeLang(lang)) {
        "en" -> if (enroll) "Confirm with fingerprint or face to enable quick unlock" else "Use fingerprint or face to unlock"
        "es" -> if (enroll) "Confirma con huella o rostro para activar el desbloqueo rápido" else "Usa huella o rostro para desbloquear"
        "fr" -> if (enroll) "Confirme avec ton empreinte ou ton visage pour activer le déverrouillage rapide" else "Utilise ton empreinte ou ton visage pour déverrouiller"
        "de" -> if (enroll) "Bestätige mit Fingerabdruck oder Gesicht, um das schnelle Entsperren zu aktivieren" else "Verwende Fingerabdruck oder Gesicht zum Entsperren"
        else -> if (enroll) "Conferma con impronta digitale o volto per abilitare lo sblocco rapido" else "Usa impronta digitale o volto per entrare"
    }

    fun biometricUsePin(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Use PIN"
        "es" -> "Usar PIN"
        "fr" -> "Utiliser le PIN"
        "de" -> "PIN verwenden"
        else -> "Usa il PIN"
    }

    fun billingNoPurchase(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "No purchase completed."
        "es" -> "No se completó ninguna compra."
        "fr" -> "Aucun achat effectué."
        "de" -> "Kein Kauf abgeschlossen."
        else -> "Nessun acquisto completato."
    }

    fun billingCanceled(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Purchase canceled."
        "es" -> "Compra cancelada."
        "fr" -> "Achat annulé."
        "de" -> "Kauf abgebrochen."
        else -> "Acquisto annullato."
    }

    fun billingUnableNow(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Unable to complete the contribution right now."
        "es" -> "No es posible completar la contribución en este momento."
        "fr" -> "Impossible de finaliser la contribution pour le moment."
        "de" -> "Der Beitrag kann derzeit nicht abgeschlossen werden."
        else -> "Impossibile completare il contributo al momento."
    }

    fun billingThankYou(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Thank you so much for your support! 💛"
        "es" -> "¡Muchas gracias por tu apoyo! 💛"
        "fr" -> "Merci du fond du cœur pour ton soutien ! 💛"
        "de" -> "Vielen Dank für deine Unterstützung! 💛"
        else -> "Grazie di cuore per il tuo supporto! 💛"
    }

    fun billingFinalizeError(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Unable to finalize the contribution right now."
        "es" -> "No se pudo finalizar la contribución en este momento."
        "fr" -> "Impossible de finaliser la contribution pour le moment."
        "de" -> "Der Beitrag konnte derzeit nicht abgeschlossen werden."
        else -> "Impossibile finalizzare il contributo al momento."
    }

    fun billingPending(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Payment pending: it will be completed once confirmed by Google Play."
        "es" -> "Pago pendiente: se completará en cuanto Google Play lo confirme."
        "fr" -> "Paiement en attente : il sera finalisé dès confirmation par Google Play."
        "de" -> "Zahlung ausstehend: Sie wird abgeschlossen, sobald Google Play sie bestätigt."
        else -> "Pagamento in sospeso: verrà completato non appena confermato da Google Play."
    }

    fun billingInvalidProduct(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Invalid support item."
        "es" -> "Artículo de apoyo no válido."
        "fr" -> "Produit de soutien non valide."
        "de" -> "Ungültiges Unterstützungsprodukt."
        else -> "Prodotto di supporto non valido."
    }

    fun billingUnavailable(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Google Play is not ready or not available on this device."
        "es" -> "Google Play no está listo o no está disponible en este dispositivo."
        "fr" -> "Google Play n'est pas prêt ou indisponible sur cet appareil."
        "de" -> "Google Play ist auf diesem Gerät nicht bereit oder nicht verfügbar."
        else -> "Google Play non ancora pronto o non disponibile su questo dispositivo."
    }

    fun billingItemNotReady(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Item not yet available on Google Play."
        "es" -> "Producto aún no disponible en Google Play."
        "fr" -> "Produit pas encore disponible sur Google Play."
        "de" -> "Produkt noch nicht bei Google Play verfügbar."
        else -> "Prodotto non ancora disponibile su Google Play (verifica la configurazione in Play Console)."
    }

    fun billingLaunchError(lang: String): String = when (normalizeLang(lang)) {
        "en" -> "Unable to open the Google Play payment sheet."
        "es" -> "No se pudo abrir la ventana de pago de Google Play."
        "fr" -> "Impossible d'ouvrir la fenêtre de paiement Google Play."
        "de" -> "Das Google Play-Zahlungsfenster konnte nicht geöffnet werden."
        else -> "Impossibile avviare la finestra di pagamento Google Play."
    }
}

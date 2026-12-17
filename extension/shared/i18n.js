// Not Simple MCP v2.1 — Shared Bilingual i18n Dictionary (EN / RU)
// Loaded both in extension HTML pages (<script src="shared/i18n.js">) and classic content scripts.
(function () {
  const DICT = {
    en: {
      // Common & Header
      app_name: 'Not Simple MCP',
      open_sidepanel_title: 'Open Side Panel',
      open_options_title: 'Open Settings',
      emergency_stop_title: 'Emergency Stop All Agents (Ctrl+Shift+X)',
      emergency_stop_btn: 'Stop All',
      bridge_connected: 'Connected',
      bridge_token_ok: 'Token OK',
      bridge_waiting: 'Offline (:18991)',
      lang_toggle_title: 'Switch Interface Language (EN / RU)',

      // Popup & Quick Controls
      sec_mode_label: 'Security Policy',
      preset_smart_guard: 'Smart Guard',
      preset_strict_ask: 'Strict Ask',
      preset_autopilot: 'Autopilot',
      quick_controls_label: 'Quick Controls',
      toggle_tab_ui_title: 'In-Tab Interactive UI',
      toggle_tab_ui_desc: 'Allow agents to show choice cards, handoff bars & mock docks on pages',
      toggle_sound_title: 'Sound Alerts',
      toggle_sound_desc: 'Play sound when user input or approval is needed',
      sound_mute_title: 'Mute / Unmute Sound Alerts',
      test_sound_btn: 'Test',
      sessions_label: 'Agent Tab Groups',
      cleanup_btn: 'Clear Done',
      cleanup_title: 'Close unpinned completed groups',
      no_sessions: 'No active agent tab groups',
      new_group_btn: 'New Group',
      test_cursor_btn: 'Test Cursor',
      hub_label: 'Local Hub (127.0.0.1:18991)',
      pair_btn: 'Auto-Pair',
      reconnect_btn: 'Reconnect',
      pin_title: 'Pin Result (keep)',
      unpin_title: 'Unpin (auto lifecycle)',
      focus_tab_title: 'Bring Tab to Focus',
      close_group_title: 'Close Group',

      // Approval actions
      allow_once: 'Allow Once',
      allow_session: 'Session',
      allow_domain: 'Domain',
      deny_btn: 'Deny',
      risk_high: 'HIGH RISK',
      risk_confirm: 'CONFIRM',
      approval_queue_title: 'Approval Queue',
      no_approvals: 'No pending approvals',
      audit_title: 'Activity Log',
      audit_empty: 'No recorded actions yet',
      clear_btn: 'Clear',
      export_json_btn: 'Export JSON',

      // Side panel specifics
      sp_title: 'Mission Control',
      sp_options_btn: 'Settings',
      sp_mode_prefix: 'Policy:',

      // Options Navigation & Sections
      opt_title: 'Settings',
      opt_save_all: 'Save Settings',
      opt_nav_security: 'Security',
      opt_nav_ui_sounds: 'In-Tab UI & Sound',
      opt_nav_lifecycle: 'Tab Groups',
      opt_nav_bridge: 'Local Bridge',
      opt_nav_audit: 'Audit Log',
      opt_sec_level_title: 'Security Level',
      opt_preset_smart_desc: 'Balanced: prompts for JS execution, file uploads, storage, dangerous clicks & untrusted domains.',
      opt_preset_strict_desc: 'Maximum control: asks before every navigation, interaction, and sensitive read.',
      opt_preset_auto_desc: 'Autonomous mode: only hard blocklist & protected browser schemes are enforced.',
      opt_granular_title: 'Action Confirmations (Smart Guard)',
      opt_protect_sensitive: 'Protect sensitive sites (banking, email, password managers, crypto)',
      opt_confirm_dangerous: 'Confirm clicks or input containing risky words (Pay, Delete, Transfer, Send)',
      opt_confirm_js: 'Confirm JavaScript execution (javascript_tool)',
      opt_confirm_upload: 'Confirm file and image uploads (file_upload, upload_image)',
      opt_confirm_net_body: 'Confirm reading HTTP response bodies (read_network_body)',
      opt_confirm_net_mock: 'Confirm live network mocking & interception (network_intercept)',
      opt_confirm_storage: 'Confirm Cookies & Web Storage access (storage_manager)',
      opt_confirm_workspace: 'Confirm reading history, bookmarks, downloads & all tabs (chrome_context)',
      opt_confirm_adopt: 'Confirm adopting existing user tabs into agent sessions (adopt_tab)',
      opt_confirm_new_domain: 'Ask before opening a new untrusted domain',
      opt_allow_file_urls: 'Allow local file:// URL access',
      opt_allowlist_title: 'Allowed Domains (1 per line, supports *.domain.com)',
      opt_blocklist_title: 'Blocked Domains (1 per line, supports *.domain.com)',

      // Interactive In-Tab UI & Sound Settings (Options)
      opt_tab_ui_card_title: 'Interactive In-Tab Overlays (Opt-In)',
      opt_enable_tab_ui: 'Allow interactive overlays inside web pages',
      opt_tab_ui_note: 'Disabled by default. When enabled, works on any website except your explicit Blocked Domains list (protected chrome:// schemes always stay blocked).',
      opt_tab_ui_widgets_label: '4 built-in Shadow DOM widgets:',
      widget_ask_title: 'Choice & Form Card',
      widget_ask_desc: 'Buttons, radios, checkboxes & inputs for agent branching',
      widget_handoff_title: 'Human Handoff',
      widget_handoff_desc: 'Non-blocking pause bar for manual login, 2FA or verification',
      widget_mock_title: 'QA Mock Switcher',
      widget_mock_desc: 'Floating network_intercept presets (200 / 500 / Delay)',
      widget_prog_title: 'Progress & Controls',
      widget_prog_desc: 'Step tracker with Pause, Skip Step & Stop controls',
      opt_sound_studio_title: 'Sound Notifications',
      opt_sound_enabled: 'Enable sound alerts',
      opt_sound_volume: 'Volume',
      opt_sound_tone: 'Notification Sound',
      tone_chime: 'Chime',
      tone_bell: 'Crystal Bell',
      tone_pulse: 'Soft Pulse',
      tone_ping: 'Ping',
      tone_arcade: 'Arcade',
      opt_sound_events: 'Play Sound On',
      opt_sound_on_action: 'User action needed (risk approvals, choice cards & handoff)',
      opt_sound_on_complete: 'Agent task completed',
      opt_sound_on_error: 'Error, denial, or Emergency Stop',
      opt_test_action_sound: 'Action Needed',
      opt_test_complete_sound: 'Completed',
      opt_test_error_sound: 'Error / Stop',

      // Lifecycle, Bridge & Audit Table
      opt_life_title: 'Default Tab Group Lifecycle',
      life_auto: 'Auto — collapse after 18s, remove after idle timeout',
      life_ephemeral: 'Ephemeral — close temporary group immediately on completion',
      life_keep: 'Keep — always keep group pinned for manual inspection',
      opt_life_timeout: 'Auto-cleanup idle timeout (minutes)',
      opt_life_close_disc: 'Close auto groups when MCP client disconnects',
      opt_life_isolated: 'Open new agent sessions in isolated Chrome windows by default',
      opt_bridge_title: 'Local MCP Hub Connection',
      opt_bridge_url_label: 'WebSocket Endpoint',
      opt_bridge_token_label: 'Local Pairing Token',
      opt_bridge_token_placeholder: 'Leave blank or click Auto-Pair Local Hub',
      opt_pair_full: 'Auto-Pair with Local Hub (:18991)',
      th_time: 'Time',
      th_agent: 'Agent',
      th_tool: 'Tool',
      th_domain: 'Domain',
      th_risk: 'Risk',
      th_status: 'Status',
      toast_saved: 'Settings saved',
      toast_paired: 'Paired with hub ({preview})',
      toast_pair_error: 'Pairing failed: {error}',
      toast_reconnecting: 'Reconnecting bridge...',
      toast_audit_cleared: 'Audit log cleared',

      // GIF Viewer
      gif_title: 'GIF Recording Export',
      gif_hint: 'Click the preview image below to download the animated GIF',
      gif_not_found: 'GIF recording data was not found or has expired.',

      // In-Page Shadow DOM Indicator & 4 Widgets
      page_stop_default: 'Not Simple MCP controls this tab',
      page_stop_btn: 'Stop',
      page_perm_title_prefix: 'Action Required',
      page_perm_default_desc: 'Allow {tool} on {domain}?',
      page_ask_submit: 'Submit Selection',
      page_ask_cancel: 'Cancel',
      page_handoff_badge: 'HUMAN HANDOFF',
      page_handoff_default_title: 'Manual Step Required',
      page_handoff_default_desc: 'Complete the manual step on this page (such as login, 2FA, or verification), then click Continue.',
      page_handoff_continue: 'Continue Agent',
      page_handoff_cancel: 'Cancel',
      page_mock_title: 'QA Mock Switcher',
      page_mock_reload: 'Reload on switch',
      page_mock_continue: 'Continue with Preset',
      page_mock_routes_active: '{count} route(s)',
      page_mock_live: 'Live Network',
      page_prog_title: 'Agent Progress',
      page_prog_pause: 'Pause',
      page_prog_resume: 'Resume',
      page_prog_skip: 'Skip Step',
      page_prog_cancel: 'Stop',
      page_prog_paused_badge: 'PAUSED',
      page_move_top: 'Move to top',
      page_move_bottom: 'Move to bottom',
      page_tab_ask_title: '{agent} requests access to this tab',
      page_tab_ask_allow: 'Share Tab',
      page_tab_ask_deny: 'Decline',
      page_pick_element_hint: 'Hover and click an element to send to agent (Esc to cancel)',
      page_pick_region_hint: 'Drag to select an area, press Enter for full viewport, or Esc to cancel',
      sp_tools_title: 'Studio & Human Tools',
      sp_pick_el_btn: 'Pick Element',
      sp_pick_area_btn: 'Capture Area',
      sp_share_tab_btn: 'Share Tab',
      sp_rec_start_btn: 'Record Flow',
      sp_rec_stop_btn: 'Stop & Save',
      sp_trace_export_btn: 'Export Trace JSONL',
      sp_trace_pill_toggle: 'Live Performance Trace Pill',
      sp_workflows_title: 'Saved Workflows',
      sp_no_workflows: 'No recorded workflows yet',
      sp_run_wf_btn: 'Run',
      sp_del_wf_btn: 'Del',
      opt_confirm_domain_trans: 'Confirm unexpected cross-domain redirects during actions',
      popup_userscripts_btn: 'Scripts',
      sp_stickers_btn: 'Pin Notes',
      sp_userscripts_title: 'Automation Scripts (.user.js)',
      sp_new_userscript_btn: '+ Script',
      sp_no_userscripts: 'No automation scripts yet. Agents or you can save persistent QA scripts & CSS overrides.',
      sp_us_on_tab: 'THIS TAB',
      opt_nav_userscripts: 'Automation Scripts',
      opt_us_title: 'Persistent MCP Automation & QA Userscripts (.user.js / GM_* API)',
      opt_us_api_ok: 'chrome.userScripts MV3 API is active — JS scripts run automatically on matching pages.',
      opt_us_api_off: 'Enable "Allow User Scripts" (or Developer Mode) in chrome://extensions Details for Not Simple MCP so JS userscripts auto-run on load. Custom CSS & DOM rules work immediately.',
      opt_us_new_btn: '+ New Script',
      opt_us_import_btn: 'Import .user.js',
      opt_us_editor_title: 'Script & Site Mod Editor',
      opt_us_name_label: 'Script Name',
      opt_us_matches_label: 'URL Match Patterns (comma or newline separated, e.g. *://*.example.com/*)',
      opt_us_runat_label: 'Run At',
      opt_us_world_label: 'Execution World',
      opt_us_js_label: 'JavaScript (supports // ==UserScript== header & GM_* APIs)',
      opt_us_css_label: 'Persistent Custom CSS (optional)',
      opt_us_save_btn: 'Save Userscript',
      opt_us_export_btn: 'Export .user.js',
      opt_mgmt_perm_title: 'Unpacked Extension Dev Reload (Optional)',
      opt_mgmt_perm_desc: 'Grant optional chrome.management access so agents can list & reload local unpacked extensions.',
      opt_mgmt_perm_btn: 'Enable Dev Extension Management',
      opt_mgmt_perm_ok: 'Dev Extension Management Active',
    },
    ru: {
      // Common & Header
      app_name: 'Not Simple MCP',
      open_sidepanel_title: 'Боковая панель',
      open_options_title: 'Настройки',
      emergency_stop_title: 'Остановить всех агентов (Ctrl+Shift+X)',
      emergency_stop_btn: 'Стоп',
      bridge_connected: 'Подключено',
      bridge_token_ok: 'Токен ОК',
      bridge_waiting: 'Нет связи (:18991)',
      lang_toggle_title: 'Сменить язык (EN / RU)',

      // Popup & Quick Controls
      sec_mode_label: 'Режим безопасности',
      preset_smart_guard: 'Smart Guard',
      preset_strict_ask: 'Strict Ask',
      preset_autopilot: 'Autopilot',
      quick_controls_label: 'Быстрые настройки',
      toggle_tab_ui_title: 'Интерфейс агента во вкладках',
      toggle_tab_ui_desc: 'Показывать карточки выбора, Handoff и моки прямо на страницах',
      toggle_sound_title: 'Звуковые сигналы',
      toggle_sound_desc: 'Проигрывать сигнал, когда требуется ваше действие',
      sound_mute_title: 'Включить или выключить звук',
      test_sound_btn: 'Тест',
      sessions_label: 'Группы вкладок',
      cleanup_btn: 'Очистить',
      cleanup_title: 'Закрыть незакреплённые завершённые группы',
      no_sessions: 'Активных групп пока нет',
      new_group_btn: 'Новая группа',
      test_cursor_btn: 'Тест курсора',
      hub_label: 'Локальный мост (127.0.0.1:18991)',
      pair_btn: 'Привязать',
      reconnect_btn: 'Обновить',
      pin_title: 'Закрепить группу (keep)',
      unpin_title: 'Открепить (auto)',
      focus_tab_title: 'Перейти во вкладку',
      close_group_title: 'Закрыть группу',

      // Approval actions
      allow_once: '1 раз',
      allow_session: 'Сессия',
      allow_domain: 'Домен',
      deny_btn: 'Запретить',
      risk_high: 'ОПАСНО',
      risk_confirm: 'ЗАПРОС',
      approval_queue_title: 'Ожидают подтверждения',
      no_approvals: 'Запросов пока нет',
      audit_title: 'История действий',
      audit_empty: 'История пока пуста',
      clear_btn: 'Очистить',
      export_json_btn: 'Скачать JSON',

      // Side panel specifics
      sp_title: 'Панель управления',
      sp_options_btn: 'Настройки',
      sp_mode_prefix: 'Режим:',

      // Options Navigation & Sections
      opt_title: 'Настройки',
      opt_save_all: 'Сохранить',
      opt_nav_security: 'Безопасность',
      opt_nav_ui_sounds: 'Интерфейс и звук',
      opt_nav_lifecycle: 'Группы вкладок',
      opt_nav_bridge: 'Подключение',
      opt_nav_audit: 'Журнал',
      opt_sec_level_title: 'Уровень защиты',
      opt_preset_smart_desc: 'Сбалансированный режим: спрашивает при JS, загрузке файлов, работе с cookies, опасных кликах и новых сайтах.',
      opt_preset_strict_desc: 'Максимум контроля: подтверждение перед каждым переходом, кликом и чтением.',
      opt_preset_auto_desc: 'Автопилот: действует только чёрный список доменов и защита системных вкладок.',
      opt_granular_title: 'Подтверждения действий (Smart Guard)',
      opt_protect_sensitive: 'Защищать чувствительные сайты (банки, почта, менеджеры паролей, биржи)',
      opt_confirm_dangerous: 'Спрашивать при кликах с опасными словами (Оплатить, Удалить, Перевести)',
      opt_confirm_js: 'Подтверждать выполнение JS-кода (javascript_tool)',
      opt_confirm_upload: 'Подтверждать загрузку файлов и изображений (file_upload, upload_image)',
      opt_confirm_net_body: 'Подтверждать чтение тела HTTP-ответов (read_network_body)',
      opt_confirm_net_mock: 'Подтверждать перехват и подмену трафика (network_intercept)',
      opt_confirm_storage: 'Подтверждать доступ к Cookies и Storage (storage_manager)',
      opt_confirm_workspace: 'Подтверждать чтение истории, закладок, загрузок и вкладок (chrome_context)',
      opt_confirm_adopt: 'Подтверждать захват ваших вкладок в группу агента (adopt_tab)',
      opt_confirm_new_domain: 'Спрашивать при первом открытии нового домена',
      opt_allow_file_urls: 'Разрешить доступ к локальным file:// страницам',
      opt_allowlist_title: 'Разрешённые домены (по 1 в строке, можно *.domain.com)',
      opt_blocklist_title: 'Заблокированные домены (по 1 в строке, можно *.domain.com)',

      // Interactive In-Tab UI & Sound Settings (Options)
      opt_tab_ui_card_title: 'Интерактивный интерфейс во вкладках',
      opt_enable_tab_ui: 'Разрешить виджеты агента поверх веб-страниц',
      opt_tab_ui_note: 'По умолчанию выключено. Когда включено — работает на любых сайтах, кроме вашего чёрного списка доменов (схемы chrome:// всегда недоступны).',
      opt_tab_ui_widgets_label: '4 встроенных виджета в изолированном Shadow DOM:',
      widget_ask_title: 'Карточка выбора',
      widget_ask_desc: 'Кнопки, списки и поля ввода для ветвления сценария',
      widget_handoff_title: 'Передача человеку',
      widget_handoff_desc: 'Панель паузы для ручного входа, 2FA или проверки',
      widget_mock_title: 'QA-моки сети',
      widget_mock_desc: 'Быстрое переключение network_intercept прямо на сайте',
      widget_prog_title: 'Прогресс и пауза',
      widget_prog_desc: 'Список шагов с кнопками Пауза, Пропустить и Стоп',
      opt_sound_studio_title: 'Звуковые уведомления',
      opt_sound_enabled: 'Включить звук уведомлений',
      opt_sound_volume: 'Громкость',
      opt_sound_tone: 'Мелодия уведомления',
      tone_chime: 'Колокольчик',
      tone_bell: 'Кристалл',
      tone_pulse: 'Импульс',
      tone_ping: 'Пинг',
      tone_arcade: 'Аркада',
      opt_sound_events: 'Когда играть звук',
      opt_sound_on_action: 'Когда нужно ваше действие (подтверждение риска, выбор во вкладке, Handoff)',
      opt_sound_on_complete: 'Когда задача или сессия завершена',
      opt_sound_on_error: 'При ошибке, отказе или экстренной остановке',
      opt_test_action_sound: 'Нужно действие',
      opt_test_complete_sound: 'Завершено',
      opt_test_error_sound: 'Ошибка / Стоп',

      // Lifecycle, Bridge & Audit Table
      opt_life_title: 'Автоуборка групп вкладок',
      life_auto: 'Auto — свернуть через 18с и закрыть после простоя',
      life_ephemeral: 'Ephemeral — закрывать группу сразу после завершения',
      life_keep: 'Keep — всегда оставлять группу открытой и закреплённой',
      opt_life_timeout: 'Удалять неактивные группы через (минут)',
      opt_life_close_disc: 'Закрывать auto-группы при отключении клиента',
      opt_life_isolated: 'По умолчанию открывать новые сессии в отдельных окнах Chrome',
      opt_bridge_title: 'Подключение к локальному хабу',
      opt_bridge_url_label: 'Адрес WebSocket',
      opt_bridge_token_label: 'Токен сопряжения',
      opt_bridge_token_placeholder: 'Оставьте пустым или нажмите «Автопривязка»',
      opt_pair_full: 'Автопривязка к локальному хабу (:18991)',
      th_time: 'Время',
      th_agent: 'Агент',
      th_tool: 'Инструмент',
      th_domain: 'Домен',
      th_risk: 'Риск',
      th_status: 'Статус',
      toast_saved: 'Настройки сохранены',
      toast_paired: 'Токен привязан ({preview})',
      toast_pair_error: 'Ошибка: {error}',
      toast_reconnecting: 'Переподключение...',
      toast_audit_cleared: 'Журнал очищен',

      // GIF Viewer
      gif_title: 'Запись экрана в GIF',
      gif_hint: 'Нажмите на картинку ниже, чтобы скачать GIF',
      gif_not_found: 'Запись GIF не найдена или устарела.',

      // In-Page Shadow DOM Indicator & 4 Widgets
      page_stop_default: 'Вкладкой управляет Not Simple MCP',
      page_stop_btn: 'Стоп',
      page_perm_title_prefix: 'Требуется подтверждение',
      page_perm_default_desc: 'Разрешить {tool} на {domain}?',
      page_ask_submit: 'Подтвердить',
      page_ask_cancel: 'Отмена',
      page_handoff_badge: 'РУЧНОЙ ШАГ',
      page_handoff_default_title: 'Нужно ваше действие',
      page_handoff_default_desc: 'Выполните действие на странице (вход, 2FA или проверку) и нажмите «Продолжить».',
      page_handoff_continue: 'Продолжить',
      page_handoff_cancel: 'Отмена',
      page_mock_title: 'QA Моки сети',
      page_mock_reload: 'Обновить вкладку',
      page_mock_continue: 'Продолжить с моком',
      page_mock_routes_active: 'моков: {count}',
      page_mock_live: 'Без моков',
      page_prog_title: 'Ход работы',
      page_prog_pause: 'Пауза',
      page_prog_resume: 'Дальше',
      page_prog_skip: 'Пропустить',
      page_prog_cancel: 'Стоп',
      page_prog_paused_badge: 'ПАУЗА',
      page_move_top: 'Переместить наверх',
      page_move_bottom: 'Переместить вниз',
      page_tab_ask_title: '{agent} просит доступ к этой вкладке',
      page_tab_ask_allow: 'Поделиться',
      page_tab_ask_deny: 'Отклонить',
      page_pick_element_hint: 'Наведите и кликните по элементу для агента (Esc — отмена)',
      page_pick_region_hint: 'Выделите область мышкой, Enter — весь экран, Esc — отмена',
      sp_tools_title: 'Инструменты и запись',
      sp_pick_el_btn: 'Выбрать элемент',
      sp_pick_area_btn: 'Скрин области',
      sp_share_tab_btn: 'Дать вкладку',
      sp_rec_start_btn: 'Записать флоу',
      sp_rec_stop_btn: 'Стоп и сохр.',
      sp_trace_export_btn: 'Скачать JSONL-трейс',
      sp_trace_pill_toggle: 'Таблетка спанов (Trace Pill)',
      sp_workflows_title: 'Сохранённые сценарии',
      sp_no_workflows: 'Записанных сценариев пока нет',
      sp_run_wf_btn: 'Пуск',
      sp_del_wf_btn: 'Удал',
      opt_confirm_domain_trans: 'Спрашивать при неожиданной смене домена (редиректе)',
      popup_userscripts_btn: 'Скрипты',
      sp_stickers_btn: 'Стикеры',
      sp_userscripts_title: 'Скрипты автоматизации (.user.js)',
      sp_new_userscript_btn: '+ Скрипт',
      sp_no_userscripts: 'Скриптов автоматизации пока нет. Вы или MCP-агент можете сохранять QA-скрипты и CSS для сайтов.',
      sp_us_on_tab: 'ЭТА ВКЛАДКА',
      opt_nav_userscripts: 'Скрипты (.user.js)',
      opt_us_title: 'Постоянные MCP и QA-скрипты автоматизации (.user.js / GM_* API)',
      opt_us_api_ok: 'API chrome.userScripts активно — JS-скрипты автоматически выполняются на выбранных сайтах.',
      opt_us_api_off: 'Включите переключатель «Разрешить пользовательские скрипты» (Allow User Scripts / Режим разработчика) в деталях расширения chrome://extensions для автозапуска JS. CSS и DOM-правила работают сразу.',
      opt_us_new_btn: '+ Новый скрипт',
      opt_us_import_btn: 'Импорт .user.js',
      opt_us_editor_title: 'Редактор юзерскрипта и CSS',
      opt_us_name_label: 'Название скрипта',
      opt_us_matches_label: 'Шаблоны URL (@match, через запятую или с новой строки, напр. *://*.example.com/*)',
      opt_us_runat_label: 'Момент запуска (@run-at)',
      opt_us_world_label: 'Контекст выполнения (World)',
      opt_us_js_label: 'JavaScript-код (поддерживаются // ==UserScript== и GM_* функции)',
      opt_us_css_label: 'Постоянный пользовательский CSS (опционально)',
      opt_us_save_btn: 'Сохранить юзерскрипт',
      opt_us_export_btn: 'Экспорт .user.js',
      opt_mgmt_perm_title: 'Перезагрузка dev-расширений (опционально)',
      opt_mgmt_perm_desc: 'Опциональное право chrome.management для перезагрузки распакованных расширений агентом.',
      opt_mgmt_perm_btn: 'Разрешить управление dev-расширениями',
      opt_mgmt_perm_ok: 'Управление dev-расширениями активно',
    },
  };

  let currentLang = 'en';
  const listeners = new Set();
  let storageBound = false;

  function normalizeLang(lang) {
    return lang === 'ru' ? 'ru' : 'en';
  }

  function t(key, vars = {}) {
    const pack = DICT[currentLang] || DICT.en;
    let str = pack[key] !== undefined ? pack[key] : DICT.en[key] !== undefined ? DICT.en[key] : key;
    if (vars && typeof vars === 'object') {
      for (const [k, v] of Object.entries(vars)) {
        str = str.replaceAll(`{${k}}`, v === undefined || v === null ? '' : String(v));
      }
    }
    return str;
  }

  function applyDom(root = document) {
    if (!root || !root.querySelectorAll) return;
    if (root === document && document.documentElement) {
      document.documentElement.lang = currentLang;
    }
    for (const el of root.querySelectorAll('[data-i18n]')) {
      const key = el.getAttribute('data-i18n');
      if (key) el.textContent = t(key);
    }
    for (const el of root.querySelectorAll('[data-i18n-title]')) {
      const key = el.getAttribute('data-i18n-title');
      if (key) el.setAttribute('title', t(key));
    }
    for (const el of root.querySelectorAll('[data-i18n-placeholder]')) {
      const key = el.getAttribute('data-i18n-placeholder');
      if (key) el.setAttribute('placeholder', t(key));
    }
    for (const el of root.querySelectorAll('[data-lang-opt]')) {
      el.classList.toggle('active', el.getAttribute('data-lang-opt') === currentLang);
    }
  }

  function isExtensionPage() {
    const base = typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL('') : '';
    return Boolean(base) && typeof location !== 'undefined' && String(location.href).startsWith(base);
  }

  function notifyListeners() {
    if (typeof document !== 'undefined' && isExtensionPage()) {
      applyDom(document);
    }
    for (const fn of Array.from(listeners)) {
      try {
        fn(currentLang);
      } catch {}
    }
  }

  async function init(onChange) {
    if (typeof onChange === 'function') listeners.add(onChange);
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        const res = await chrome.storage.local.get('nsmUiLang');
        currentLang = normalizeLang(res?.nsmUiLang || 'en');
        if (!storageBound && chrome.storage.onChanged) {
          storageBound = true;
          chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'local' && changes.nsmUiLang) {
              const next = normalizeLang(changes.nsmUiLang.newValue);
              if (next !== currentLang) {
                currentLang = next;
                notifyListeners();
              }
            }
          });
        }
      }
    } catch {}
    notifyListeners();
    return currentLang;
  }

  async function setLang(lang) {
    const next = normalizeLang(lang);
    currentLang = next;
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local.set({ nsmUiLang: next });
      }
    } catch {}
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage({ type: 'UI_SET_LANGUAGE', lang: next }).catch(() => {});
      }
    } catch {}
    notifyListeners();
    return next;
  }

  globalThis.NsmI18n = {
    DICT,
    getLang: () => currentLang,
    init,
    setLang,
    t,
    applyDom,
  };
})();

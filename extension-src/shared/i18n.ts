// The texts of the interface. Loaded both in extension HTML pages (<script src="shared/i18n.js">) and classic content scripts,
// so into every web page: only English and Russian are built in, the other languages are files in locales/.
const LANGUAGES = {
  en: 'English',
  ru: 'Русский',
  de: 'Deutsch',
  es: 'Español (España)',
  'es-419': 'Español (Latinoamérica)',
  fr: 'Français',
  hi: 'हिन्दी',
  id: 'Bahasa Indonesia',
  it: 'Italiano',
  ja: '日本語',
  ko: '한국어',
  'pt-BR': 'Português (Brasil)',
};
type Lang = keyof typeof LANGUAGES;
export type Texts = Record<string, string>;
type LangListener = (lang: Lang) => void;

export interface I18n {
  LANGUAGES: Record<Lang, string>;
  DICT: Record<'en' | 'ru', Texts>;
  getLang(): Lang;
  init(onChange?: LangListener): Promise<Lang>;
  /** Only for the pages and the service worker of the extension. */
  setLang(lang: string): Promise<Lang>;
  t(key: string, vars?: Record<string, unknown>): string;
  applyDom(root?: ParentNode): void;
}

declare global {
  var NsmI18n: I18n;
}

(function () {
  const DICT: I18n['DICT'] = {
    en: {
      opt_us_edit_btn: 'Edit',
      sp_wf_steps: 'Steps: {n}',
      sp_wf_left_out: 'secrets left out: {n}',
      sp_audit_sub: '{agent} on {domain}',
      setup_first_title: 'Connect your agent',
      setup_first_text: 'Copy this and send it to your AI agent. It sets everything up.',
      setup_no_hub_title: 'No agent is connected',
      setup_no_hub_text: 'The hub starts together with your agent. If the agent runs and this stays, send it this text.',
      setup_again_title: 'Pair this browser again',
      setup_again_text: 'The hub on this computer does not know this browser. Copy this and send it to your AI agent.',
      setup_stranger_title: 'This is not your hub',
      setup_stranger_text: 'The program at the hub address is not the hub this browser was paired with. If you have set up the hub anew, send this to your agent.',
      setup_version_title: 'The hub and the extension do not match',
      setup_version_text: 'Another version of the hub, or another program, answers at the hub address. Your agent can fix it with this.',
      setup_prompt_label: 'Text for your agent',
      setup_copy: 'Copy',
      setup_copied: 'Copied',
      setup_copy_failed: 'Press Ctrl+C',
      setup_new_code: 'New code',
      welcome_update_title: 'Not Simple MCP is updated: pair this browser',
      welcome_update_text: 'From version 3 on, an agent can use only a browser that was paired with it once. Your settings and lists stay as they were. Copy the text below and send it to your AI agent. It does the rest.',
      welcome_done_title: 'Your browser is connected',
      welcome_done_text: 'Ask your agent to open a page in Chrome. It works in its own tab group, and asks you before anything risky.',
      bridge_connecting: 'Connecting',
      bridge_connected: 'Connected to hub',
      'bridge_no-hub': 'Hub offline',
      bridge_unpaired: 'Not paired',
      bridge_unauthorized: 'Not paired',
      'bridge_version-mismatch': 'Versions differ',
      approval_title: '{agent} wants to use {tool}',
      session_waiting: 'Waiting for you',
      tabs_one: '{n} tab',
      tabs_few: '{n} tabs',
      tabs_many: '{n} tabs',
      tabs_other: '{n} tabs',
      // Common & Header
      app_name: 'Not Simple MCP',
      open_sidepanel_title: 'Open side panel (Ctrl+Shift+Y)',
      open_options_title: 'Settings',
      emergency_stop_title: 'Stop all agents (Ctrl+Shift+X)',
      emergency_stop_btn: 'Stop all',
      schedules_paused: 'Schedules paused: {n}. Turn them on again in the settings, under "{tab}".',
      schedules_not_paused: 'The schedules are still on: {reason}',
      lang_toggle_title: 'Interface language',

      // Popup & Quick Controls
      sec_mode_label: 'Security mode',
      preset_smart_guard: 'Smart guard',
      preset_strict_ask: 'Strict ask',
      preset_autopilot: 'Autopilot',
      toggle_tab_ui_title: 'Agent UI in tabs',
      toggle_tab_ui_desc: 'Choice cards and handoff bars on pages',
      toggle_sound_title: 'Sound alerts',
      toggle_sound_desc: 'When an agent needs you',
      sound_mute_title: 'Sound alerts on or off',
      test_sound_btn: 'Play',
      sessions_label: 'Tab groups',
      cleanup_btn: 'Clear done',
      cleanup_title: 'Close unpinned groups that are finished or idle',
      no_sessions: 'No agent tab groups yet',
      new_group_btn: 'New group',
      test_cursor_btn: 'Test cursor',
      test_cursor_failed: 'The test cursor does not reach this page. Open an ordinary web page, or reload this one.',
      no_answer: 'The extension does not answer. Reload it at chrome://extensions.',
      hub_label: 'Hub address',
      reconnect_btn: 'Reconnect',
      pin_title: 'Keep this group',
      unpin_title: 'Stop keeping this group',
      focus_tab_title: 'Show tab',
      close_group_title: 'Close group',

      // Approval actions
      allow_once: 'Allow once',
      allow_hour: 'Allow for 1 hour',
      allow_session: 'Allow for this session',
      allow_domain: 'Always allow on this site',
      deny_btn: 'Deny',
      approval_timeout: 'Without an answer it is refused after 90 seconds.',
      risk_high: 'High risk',
      risk_confirm: 'Confirm',
      approval_queue_title: 'Waiting for approval',
      approval_window_note: 'Closing this window refuses everything in it.',
      update_ready: 'Version {version} is ready. Updating interrupts agents that are working now.',
      update_btn: 'Update now',
      protected_title: 'Protected field',
      protected_text: '{agent} needs a value it must not see. What you type goes straight into this site:',
      protected_insecure: 'This site is not encrypted: others on the network can read what you type.',
      protected_field: 'Value',
      protected_show: 'Show',
      protected_fill: 'Fill in',
      protected_over: 'Nothing was filled in: the page has changed, or five minutes are over. The agent can ask again.',
      managed_note: 'Set by your administrator',
      managed_blocked: 'Also blocked by your administrator:',
      audit_title: 'Activity',
      audit_empty: 'No recorded actions yet',
      clear_btn: 'Clear',
      export_json_btn: 'Export JSON',

      // Side panel specifics
      sp_options_btn: 'Settings',

      // Options Navigation & Sections
      opt_title: 'Settings',
      opt_save_all: 'Save',
      opt_nav_security: 'Security',
      opt_nav_ui_sounds: 'Agent UI and sound',
      opt_nav_lifecycle: 'Tab groups',
      opt_nav_bridge: 'Hub',
      opt_nav_audit: 'Activity',
      opt_sec_level_title: 'Security mode',
      opt_preset_smart_desc: 'Asks before JavaScript, file uploads, storage access, risky clicks and new sites.',
      opt_preset_strict_desc: 'Asks before every navigation, click and sensitive read.',
      opt_preset_auto_desc: 'Never asks, and sensitive sites such as banks are open too. Blocked sites and browser pages stay off limits.',
      opt_granular_title: 'Confirmations in smart guard',
      opt_protect_sensitive: 'Protect sensitive sites (banking, email, password managers, crypto)',
      opt_protect_sensitive_note: 'Agents and userscripts stay out of these sites, unless you allow one yourself or choose "{autopilot}": {sites}',
      opt_confirm_dangerous: 'Confirm clicks and input with risky words, only English and Russian ones (Pay, Delete, Transfer, Send)',
      opt_confirm_js: 'Confirm JavaScript execution (javascript_tool)',
      opt_confirm_upload: 'Confirm file and image uploads (file_upload, upload_image)',
      opt_confirm_net_body: 'Confirm reading response bodies (read_network_body)',
      opt_confirm_net_mock: 'Confirm network mocking (network_intercept)',
      opt_confirm_storage: 'Confirm cookie and web storage access (storage_manager)',
      opt_confirm_workspace: 'Confirm reading history, bookmarks, downloads and all tabs (chrome_context)',
      opt_confirm_adopt: 'Confirm taking over your open tabs (adopt_tab)',
      opt_confirm_new_domain: 'Ask before opening a new untrusted domain',
      opt_allow_file_urls: 'Allow file:// pages',
      opt_allowlist_title: 'Allowed sites, one per line (*.example.com works)',
      opt_allowlist_note: 'The answer "{always}" adds the site here, for every agent, until you delete the line. "{session}" ends when Chrome closes or with "{stop}".',
      opt_blocklist_title: 'Blocked sites, one per line (*.example.com and example.com/admin work)',

      // Interactive In-Tab UI & Sound Settings (Options)
      opt_tab_ui_card_title: 'Agent UI on pages',
      opt_enable_tab_ui: 'Let agents show cards and bars on web pages',
      opt_tab_ui_note: 'Off by default. When on, it works on every site except your blocked sites. Browser pages (chrome://) stay blocked.',
      opt_tab_ui_widgets_label: 'Widgets',
      widget_ask_title: 'Choice & Form Card',
      widget_ask_desc: 'Buttons, radios, checkboxes & inputs for agent branching',
      widget_handoff_title: 'Human Handoff',
      widget_handoff_desc: 'Non-blocking pause bar for manual login, 2FA or verification',
      widget_mock_title: 'QA Mock Switcher',
      widget_mock_desc: 'Floating network_intercept presets (200 / 500 / Delay)',
      widget_prog_title: 'Progress & Controls',
      widget_prog_desc: 'Step tracker with Pause, Skip Step & Stop controls',
      opt_notify_title: 'Notifications',
      opt_notify_enabled: 'Agent finished or is waiting for you',
      opt_notify_desc: 'A click opens its tab. Permission requests are always shown.',
      notify_finished: 'Finished',
      notify_waiting: 'Waiting for you',
      notify_permission: '{agent} asks for permission',
      opt_sound_studio_title: 'Sound',
      opt_sound_enabled: 'Sound alerts',
      opt_sound_volume: 'Volume',
      opt_sound_tone: 'Tone',
      tone_chime: 'Chime',
      tone_bell: 'Crystal Bell',
      tone_pulse: 'Soft Pulse',
      tone_ping: 'Ping',
      tone_arcade: 'Arcade',
      opt_sound_events: 'Play a sound when',
      opt_sound_on_action: 'An agent needs you (approval, choice card, handoff)',
      opt_sound_on_complete: 'An agent finishes a task',
      opt_sound_on_error: 'Something fails or is stopped',
      opt_test_action_sound: 'Needs you',
      opt_test_complete_sound: 'Finished',
      opt_test_error_sound: 'Error',

      // Lifecycle, Bridge & Audit Table
      opt_life_title: 'When an agent finishes',
      life_auto: 'Auto: collapse in a pause, close some time after the end',
      life_ephemeral: 'Ephemeral: close right away',
      life_keep: 'Keep: leave the group open',
      opt_life_timeout: 'After this many minutes without a call: close groups of agents that have finished, and stop debugging the tabs of silent ones. Tabs you use stay open.',
      opt_life_close_disc: 'Close auto groups when the agent disconnects',
      opt_life_isolated: 'Open new agent sessions in a separate window',
      opt_bridge_title: 'Hub connection',
      opt_bridge_url_label: 'Hub address',
      th_time: 'Time',
      th_agent: 'Agent',
      th_tool: 'Tool',
      th_domain: 'Domain',
      th_risk: 'Risk',
      th_status: 'Status',
      toast_saved: 'Settings saved',
      toast_reconnecting: 'Reconnecting bridge...',
      toast_audit_cleared: 'Audit log cleared',

      // GIF Viewer
      gif_title: 'GIF Recording Export',
      gif_hint: 'Click the preview image below to download the animated GIF',
      gif_not_found: 'GIF recording data was not found or has expired.',

      // In-Page Shadow DOM Indicator & 4 Widgets
      page_stop_default: 'Not Simple MCP controls this tab',
      page_stop_btn: 'Stop',
      page_perm_default_desc: 'Allow {tool} on {domain}?',
      page_ask_submit: 'Send',
      page_ask_cancel: 'Cancel',
      page_ask_title: 'Your answer is needed',
      page_ask_required: 'Fill in this field.',
      page_close: 'Close',
      page_collapse: 'Collapse',
      page_expand: 'Expand',
      page_step_pending: 'not started',
      page_step_in_progress: 'in progress',
      page_step_done: 'done',
      page_step_error: 'error',
      page_step_skipped: 'skipped',
      page_note_hint: 'Click an element to attach a note',
      page_note_freeze: 'Freeze',
      page_note_frozen: 'Frozen',
      page_note_done: '✓ Done ({count})',
      page_note_placeholder: 'Comment for the agent, Enter pins it',
      page_note_pin: 'Pin note',
      page_trace_title: 'Download the trace as JSONL',
      page_trace_calls: 'Calls: {n}',
      page_handoff_badge: 'Your turn',
      page_handoff_default_title: 'Your step',
      page_handoff_default_desc: 'Finish this step on the page (sign in, 2FA or a check), then press Continue.',
      page_handoff_continue: 'Continue',
      page_handoff_cancel: 'Cancel',
      page_mock_title: 'Mock responses',
      page_mock_reload: 'Reload on switch',
      page_mock_continue: 'Continue with this preset',
      page_mock_routes_active: '{count} active',
      page_mock_live: 'Live network',
      page_prog_title: 'Agent progress',
      page_prog_pause: 'Pause',
      page_prog_resume: 'Resume',
      page_prog_skip: 'Skip step',
      page_prog_cancel: 'Stop',
      page_prog_paused_badge: 'Paused',
      page_move_top: 'Move to top',
      page_move_bottom: 'Move to bottom',
      page_tab_ask_title: '{agent} requests access to this tab',
      page_tab_ask_allow: 'Share tab',
      page_tab_ask_deny: 'Decline',
      page_pick_element_hint: 'Click an element to send it to the agent. Esc cancels.',
      page_pick_region_hint: 'Drag to select an area. Enter takes the whole view, Esc cancels.',
      sp_tools_title: 'Tools',
      sp_pick_el_btn: 'Pick element',
      sp_pick_area_btn: 'Capture area',
      sp_share_tab_btn: 'Share tab',
      sp_rec_start_btn: 'Record flow',
      sp_rec_stop_btn: 'Stop and save',
      recording_badge: 'Recording',
      recording_left_out: 'A secret is left out: {name}',
      sp_trace_export_btn: 'Export trace',
      sp_trace_pill_toggle: 'Trace pill on pages',
      sp_run_wf_btn: 'Run',
      sp_del_wf_btn: 'Delete',
      opt_confirm_domain_trans: 'Confirm unexpected redirects to another site',
      popup_userscripts_btn: 'Scripts',
      sp_stickers_btn: 'Pin notes',
      sp_userscripts_title: 'Scripts',
      sp_new_userscript_btn: 'New script',
      sp_no_userscripts: 'No scripts yet. You or an agent can save one for a site.',
      sp_us_on_tab: 'Runs on this tab',
      opt_nav_userscripts: 'Scripts',
      opt_nav_workflows: 'Recorded flows',
      opt_workflows_empty: 'Nothing recorded yet. You can record a flow in the side panel.',
      opt_schedules_title: 'Schedules',
      opt_schedules_empty: 'No schedules. An agent can make a recorded flow run at set times.',
      sched_every: 'Every {n} min',
      sched_daily: 'Every day at {time}',
      sched_ran: 'Last run: {time}',
      sched_failed: 'Last run: {time}, failed: {reason}',
      confirm_delete: 'Delete "{name}"?',
      confirm_delete_flow: 'Delete "{name}" and its schedules?',
      confirm_clear_audit: 'Clear the whole history?',
      opt_us_title: 'Site scripts (.user.js)',
      opt_us_api_ok: 'User scripts are on. JavaScript runs on matching pages.',
      opt_us_api_off: 'Turn on "Allow User Scripts" for Not Simple MCP in chrome://extensions, then JavaScript runs on page load. CSS and DOM rules work now.',
      opt_us_new_btn: 'New script',
      opt_us_import_btn: 'Import .user.js',
      opt_us_editor_title: 'Edit script',
      opt_us_name_label: 'Name',
      opt_us_matches_label: 'Sites (URL patterns, comma or new line, e.g. *://*.example.com/*)',
      opt_us_runat_label: 'Run at',
      opt_us_world_label: 'World',
      opt_us_js_label: 'JavaScript (// ==UserScript== header and GM_* work)',
      opt_us_css_label: 'Custom CSS (optional)',
      opt_us_save_btn: 'Save script',
      opt_us_export_btn: 'Export .user.js',
      opt_native_title: 'Start the hub from Chrome',
      opt_native_desc: 'Then the hub is there before your agent starts. Pair this browser first and run this command once:',
      opt_native_used: 'In use',
      opt_native_failed: 'Not in use, the usual connection takes over: {reason}',
      opt_mgmt_perm_title: 'Reload other unpacked extensions',
      opt_mgmt_perm_desc: 'Lets agents list and reload your unpacked extensions.',
      opt_mgmt_perm_btn: 'Allow',
      opt_mgmt_perm_ok: 'Allowed',

      // Questions of the security manager
      ask_page: 'page',
      ask_more: '{n} more characters',
      ask_plan: 'Agent plan, sites: {n}',
      ask_page_tool: 'Invoke WebMCP page tool "{tool}" on {place}',
      ask_logpoint: 'Set CDP Logpoint ({at})',
      ask_init_script: 'Inject pre-document initScript on {place}',
      ask_js: 'Execute JavaScript on {place}',
      ask_upload: 'Upload file to {place}',
      ask_response: 'Read HTTP response body ({id})',
      ask_mock: 'Intercept/mock network ({pattern})',
      ask_storage: 'Access Cookies/Storage ({act}) on {place}',
      ask_context: 'Read Chrome context ({act})',
      ask_adopt: 'Adopt user tab #{id}',
      ask_risky: 'Sensitive action on {place}: "{what}"',
      ask_input: 'Input ({act}) on {place}',
      ask_every_site: 'every site',
      ask_script_create: 'Add userscript "{name}": {scope}',
      ask_script_update: 'Change userscript "{name}": {scope}',
      ask_script_run_now: 'Run once userscript "{name}": {scope}',
      ask_script_delete: 'Delete userscript "{name}": {scope}',
      ask_script_on: 'Turn on userscript "{name}": {scope}',
      ask_script_off: 'Turn off userscript "{name}": {scope}',
      ask_site_change: 'Domain transition: {from} → {to}',
      ask_blank_page: 'blank page',
      ask_search_tabs: 'Search the text of all open tabs',

      // Context menu
      menu_pick_element: 'Pick an element for the agent',
      menu_pick_region: 'Capture an area for the agent',
      menu_stickers: 'Pin feedback notes',
      menu_share_tab: 'Share this tab with the agent',
      menu_record: 'Start or stop recording',
    },
    ru: {
      opt_us_edit_btn: 'Изменить',
      sp_wf_steps: 'Шагов: {n}',
      sp_wf_left_out: 'секретов не записано: {n}',
      sp_audit_sub: '{agent} на {domain}',
      setup_first_title: 'Подключите агента',
      setup_first_text: 'Скопируйте и отправьте вашему ИИ-агенту. Он всё настроит сам.',
      setup_no_hub_title: 'Агент не подключён',
      setup_no_hub_text: 'Хаб запускается вместе с агентом. Если агент работает, а это окно осталось, отправьте ему этот текст.',
      setup_again_title: 'Подключите браузер заново',
      setup_again_text: 'Хаб на этом компьютере не знает этот браузер. Скопируйте текст и отправьте вашему ИИ-агенту.',
      setup_stranger_title: 'Это не ваш хаб',
      setup_stranger_text: 'По адресу хаба отвечает не та программа, с которой был связан браузер. Если вы настроили хаб заново, отправьте этот текст агенту.',
      setup_version_title: 'Хаб и расширение не подходят друг другу',
      setup_version_text: 'По адресу хаба отвечает другая версия хаба или другая программа. С этим текстом агент это исправит.',
      setup_prompt_label: 'Текст для агента',
      setup_copy: 'Скопировать',
      setup_copied: 'Скопировано',
      setup_copy_failed: 'Нажмите Ctrl+C',
      setup_new_code: 'Новый код',
      welcome_update_title: 'Not Simple MCP обновился: подключите браузер',
      welcome_update_text: 'Начиная с версии 3 агент работает только с тем браузером, который с ним один раз связали. Ваши настройки и списки остались как были. Скопируйте текст ниже и отправьте вашему ИИ-агенту. Остальное он сделает сам.',
      welcome_done_title: 'Браузер подключён',
      welcome_done_text: 'Попросите агента открыть страницу в Chrome. Он работает в своей группе вкладок и спрашивает вас перед рискованными действиями.',
      bridge_connecting: 'Подключение',
      bridge_connected: 'Хаб подключён',
      'bridge_no-hub': 'Нет связи с хабом',
      bridge_unpaired: 'Не подключён',
      bridge_unauthorized: 'Не подключён',
      'bridge_version-mismatch': 'Версии различаются',
      approval_title: '{agent} хочет вызвать {tool}',
      session_waiting: 'Ждёт вас',
      tabs_one: '{n} вкладка',
      tabs_few: '{n} вкладки',
      tabs_many: '{n} вкладок',
      tabs_other: '{n} вкладки',
      // Common & Header
      app_name: 'Not Simple MCP',
      open_sidepanel_title: 'Боковая панель (Ctrl+Shift+Y)',
      open_options_title: 'Настройки',
      emergency_stop_title: 'Остановить всех агентов (Ctrl+Shift+X)',
      emergency_stop_btn: 'Остановить всех',
      schedules_paused: 'Расписаний на паузе: {n}. Включить их снова можно в настройках, в разделе «{tab}».',
      schedules_not_paused: 'Расписания остались включены: {reason}',
      lang_toggle_title: 'Язык интерфейса',

      // Popup & Quick Controls
      sec_mode_label: 'Режим безопасности',
      preset_smart_guard: 'Умный',
      preset_strict_ask: 'Строгий',
      preset_autopilot: 'Автопилот',
      toggle_tab_ui_title: 'Интерфейс агента во вкладках',
      toggle_tab_ui_desc: 'Карточки выбора и панели передачи на страницах',
      toggle_sound_title: 'Звук',
      toggle_sound_desc: 'Когда агенту нужны вы',
      sound_mute_title: 'Включить или выключить звук',
      test_sound_btn: 'Проиграть',
      sessions_label: 'Группы вкладок',
      cleanup_btn: 'Убрать завершённые',
      cleanup_title: 'Закрыть незакреплённые группы, которые закончили работу или простаивают',
      no_sessions: 'Групп вкладок пока нет',
      new_group_btn: 'Новая группа',
      test_cursor_btn: 'Тест курсора',
      test_cursor_failed: 'Тест курсора на этой странице не работает. Откройте обычный сайт или обновите эту страницу.',
      no_answer: 'Расширение не отвечает. Перезагрузите его на chrome://extensions.',
      hub_label: 'Адрес хаба',
      reconnect_btn: 'Подключить',
      pin_title: 'Оставить группу',
      unpin_title: 'Не оставлять группу',
      focus_tab_title: 'Показать вкладку',
      close_group_title: 'Закрыть группу',

      // Approval actions
      allow_once: 'Разрешить один раз',
      allow_hour: 'Разрешить на 1 час',
      allow_session: 'Разрешить на эту сессию',
      allow_domain: 'Всегда разрешать на этом сайте',
      deny_btn: 'Запретить',
      approval_timeout: 'Без ответа через 90 секунд будет запрещено.',
      risk_high: 'Опасно',
      risk_confirm: 'Запрос',
      approval_queue_title: 'Ждут разрешения',
      approval_window_note: 'Закроете окно — всё, что в нём, будет запрещено.',
      update_ready: 'Готова версия {version}. Обновление прервёт агентов, которые сейчас работают.',
      update_btn: 'Обновить',
      protected_title: 'Защищённое поле',
      protected_text: '{agent} просит ввести то, что ему видеть нельзя. Введённое попадёт прямо на этот сайт:',
      protected_insecure: 'Сайт без шифрования: введённое могут прочитать другие в вашей сети.',
      protected_field: 'Значение',
      protected_show: 'Показать',
      protected_fill: 'Вставить',
      protected_over: 'Ничего не вставлено: страница изменилась или прошло пять минут. Агент может спросить ещё раз.',
      managed_note: 'Задано администратором',
      managed_blocked: 'Ещё заблокировано администратором:',
      audit_title: 'История',
      audit_empty: 'История пока пуста',
      clear_btn: 'Очистить',
      export_json_btn: 'Скачать JSON',

      // Side panel specifics
      sp_options_btn: 'Настройки',

      // Options Navigation & Sections
      opt_title: 'Настройки',
      opt_save_all: 'Сохранить',
      opt_nav_security: 'Безопасность',
      opt_nav_ui_sounds: 'Интерфейс и звук',
      opt_nav_lifecycle: 'Группы вкладок',
      opt_nav_bridge: 'Хаб',
      opt_nav_audit: 'История',
      opt_sec_level_title: 'Режим безопасности',
      opt_preset_smart_desc: 'Спрашивает перед JavaScript, загрузкой файлов, доступом к хранилищу, рискованными кликами и новыми сайтами.',
      opt_preset_strict_desc: 'Спрашивает перед каждым переходом, кликом и чтением важных данных.',
      opt_preset_auto_desc: 'Ничего не спрашивает, открыты и чувствительные сайты, например банки. Закрыты только заблокированные сайты и страницы браузера.',
      opt_granular_title: 'Что спрашивает умный режим',
      opt_protect_sensitive: 'Защищать чувствительные сайты (банки, почта, менеджеры паролей, биржи)',
      opt_protect_sensitive_note: 'Агенты и скрипты не попадут на эти сайты, пока вы сами не разрешите сайт или не выберете режим «{autopilot}»: {sites}',
      opt_confirm_dangerous: 'Спрашивать при кликах и вводе с опасными словами, только русскими и английскими (Оплатить, Удалить, Pay, Delete)',
      opt_confirm_js: 'Подтверждать выполнение JS-кода (javascript_tool)',
      opt_confirm_upload: 'Подтверждать загрузку файлов и изображений (file_upload, upload_image)',
      opt_confirm_net_body: 'Подтверждать чтение тела ответов (read_network_body)',
      opt_confirm_net_mock: 'Подтверждать подмену сетевых ответов (network_intercept)',
      opt_confirm_storage: 'Подтверждать доступ к cookies и хранилищу (storage_manager)',
      opt_confirm_workspace: 'Подтверждать чтение истории, закладок, загрузок и вкладок (chrome_context)',
      opt_confirm_adopt: 'Подтверждать захват ваших вкладок в группу агента (adopt_tab)',
      opt_confirm_new_domain: 'Спрашивать при первом открытии нового домена',
      opt_allow_file_urls: 'Разрешить страницы file://',
      opt_allowlist_title: 'Разрешённые сайты, по одному в строке (можно *.example.com)',
      opt_allowlist_note: 'Ответ «{always}» добавляет сайт сюда: для всех агентов, пока вы не удалите строку. «{session}» действует, пока вы не закроете Chrome или не нажмёте «{stop}».',
      opt_blocklist_title: 'Заблокированные сайты, по одному в строке (можно *.example.com и example.com/admin)',

      // Interactive In-Tab UI & Sound Settings (Options)
      opt_tab_ui_card_title: 'Интерфейс агента на страницах',
      opt_enable_tab_ui: 'Разрешить агентам показывать карточки и панели на сайтах',
      opt_tab_ui_note: 'По умолчанию выключено. Когда включено, работает на всех сайтах, кроме заблокированных. Страницы браузера (chrome://) закрыты всегда.',
      opt_tab_ui_widgets_label: 'Виджеты',
      widget_ask_title: 'Карточка выбора',
      widget_ask_desc: 'Кнопки, списки и поля ввода для ветвления сценария',
      widget_handoff_title: 'Передача человеку',
      widget_handoff_desc: 'Панель паузы для ручного входа, 2FA или проверки',
      widget_mock_title: 'QA-моки сети',
      widget_mock_desc: 'Плавающие готовые ответы network_intercept (200 / 500 / задержка)',
      widget_prog_title: 'Прогресс и пауза',
      widget_prog_desc: 'Список шагов с кнопками Пауза, Пропустить и Стоп',
      opt_notify_title: 'Уведомления',
      opt_notify_enabled: 'Агент закончил или ждёт вас',
      opt_notify_desc: 'Клик открывает его вкладку. Запросы разрешений приходят всегда.',
      notify_finished: 'Работа закончена',
      notify_waiting: 'Ждёт вас',
      notify_permission: '{agent} просит разрешение',
      opt_sound_studio_title: 'Звук',
      opt_sound_enabled: 'Звуковые сигналы',
      opt_sound_volume: 'Громкость',
      opt_sound_tone: 'Мелодия',
      tone_chime: 'Колокольчик',
      tone_bell: 'Кристалл',
      tone_pulse: 'Импульс',
      tone_ping: 'Пинг',
      tone_arcade: 'Аркада',
      opt_sound_events: 'Играть звук, когда',
      opt_sound_on_action: 'Агенту нужны вы (разрешение, выбор, ручной шаг)',
      opt_sound_on_complete: 'Агент закончил задачу',
      opt_sound_on_error: 'Что-то сломалось или остановлено',
      opt_test_action_sound: 'Нужны вы',
      opt_test_complete_sound: 'Завершено',
      opt_test_error_sound: 'Ошибка',

      // Lifecycle, Bridge & Audit Table
      opt_life_title: 'Когда агент закончил',
      life_auto: 'Auto: свернуть в паузе, закрыть спустя время после конца работы',
      life_ephemeral: 'Ephemeral: закрыть сразу',
      life_keep: 'Keep: оставить группу открытой',
      opt_life_timeout: 'Через столько минут без вызовов: закрыть группы агентов, которые закончили, и снять отладку с вкладок тех, кто молчит. Вкладки, которыми вы пользуетесь, остаются.',
      opt_life_close_disc: 'Закрывать auto-группы, когда агент отключился',
      opt_life_isolated: 'Открывать новые сессии агента в отдельном окне',
      opt_bridge_title: 'Подключение к хабу',
      opt_bridge_url_label: 'Адрес хаба',
      th_time: 'Время',
      th_agent: 'Агент',
      th_tool: 'Инструмент',
      th_domain: 'Домен',
      th_risk: 'Риск',
      th_status: 'Статус',
      toast_saved: 'Настройки сохранены',
      toast_reconnecting: 'Переподключение...',
      toast_audit_cleared: 'Журнал очищен',

      // GIF Viewer
      gif_title: 'Запись экрана в GIF',
      gif_hint: 'Нажмите на картинку ниже, чтобы скачать GIF',
      gif_not_found: 'Запись GIF не найдена или устарела.',

      // In-Page Shadow DOM Indicator & 4 Widgets
      page_stop_default: 'Вкладкой управляет Not Simple MCP',
      page_stop_btn: 'Стоп',
      page_perm_default_desc: 'Разрешить {tool} на {domain}?',
      page_ask_submit: 'Отправить',
      page_ask_cancel: 'Отмена',
      page_ask_title: 'Нужен ваш ответ',
      page_ask_required: 'Заполните это поле.',
      page_close: 'Закрыть',
      page_collapse: 'Свернуть',
      page_expand: 'Развернуть',
      page_step_pending: 'не начат',
      page_step_in_progress: 'идёт',
      page_step_done: 'готово',
      page_step_error: 'ошибка',
      page_step_skipped: 'пропущен',
      page_note_hint: 'Кликните по элементу, чтобы оставить заметку',
      page_note_freeze: 'Заморозить',
      page_note_frozen: 'Заморожено',
      page_note_done: '✓ Готово ({count})',
      page_note_placeholder: 'Комментарий для агента, Enter закрепит',
      page_note_pin: 'Закрепить',
      page_trace_title: 'Скачать запись в JSONL',
      page_trace_calls: 'Вызовов: {n}',
      page_handoff_badge: 'Ваш ход',
      page_handoff_default_title: 'Ваш шаг',
      page_handoff_default_desc: 'Выполните действие на странице (вход, 2FA или проверку) и нажмите «Продолжить».',
      page_handoff_continue: 'Продолжить',
      page_handoff_cancel: 'Отмена',
      page_mock_title: 'Подмена ответов',
      page_mock_reload: 'Обновить вкладку',
      page_mock_continue: 'Продолжить с этим набором',
      page_mock_routes_active: 'активно: {count}',
      page_mock_live: 'Без моков',
      page_prog_title: 'Ход работы агента',
      page_prog_pause: 'Пауза',
      page_prog_resume: 'Дальше',
      page_prog_skip: 'Пропустить шаг',
      page_prog_cancel: 'Стоп',
      page_prog_paused_badge: 'Пауза',
      page_move_top: 'Переместить наверх',
      page_move_bottom: 'Переместить вниз',
      page_tab_ask_title: '{agent} просит доступ к этой вкладке',
      page_tab_ask_allow: 'Дать вкладку',
      page_tab_ask_deny: 'Отклонить',
      page_pick_element_hint: 'Кликните по элементу, чтобы отправить его агенту. Esc отменяет.',
      page_pick_region_hint: 'Выделите область мышью. Enter берёт весь экран, Esc отменяет.',
      sp_tools_title: 'Инструменты',
      sp_pick_el_btn: 'Выбрать элемент',
      sp_pick_area_btn: 'Снять область',
      sp_share_tab_btn: 'Дать вкладку',
      sp_rec_start_btn: 'Записать сценарий',
      sp_rec_stop_btn: 'Остановить и сохранить',
      recording_badge: 'Идёт запись',
      recording_left_out: 'Секрет не записан: {name}',
      sp_trace_export_btn: 'Скачать трейс',
      sp_trace_pill_toggle: 'Плашка трейса на страницах',
      sp_run_wf_btn: 'Запустить',
      sp_del_wf_btn: 'Удалить',
      opt_confirm_domain_trans: 'Спрашивать при неожиданном переходе на другой сайт',
      popup_userscripts_btn: 'Скрипты',
      sp_stickers_btn: 'Заметки на странице',
      sp_userscripts_title: 'Скрипты',
      sp_new_userscript_btn: 'Новый скрипт',
      sp_no_userscripts: 'Скриптов пока нет. Вы или агент можете сохранить скрипт для сайта.',
      sp_us_on_tab: 'На этой вкладке',
      opt_nav_userscripts: 'Скрипты',
      opt_nav_workflows: 'Записанные сценарии',
      opt_workflows_empty: 'Пока ничего не записано. Записать сценарий можно в боковой панели.',
      opt_schedules_title: 'Расписания',
      opt_schedules_empty: 'Расписаний нет. Агент может сделать так, чтобы записанный сценарий запускался по времени.',
      sched_every: 'Каждые {n} мин',
      sched_daily: 'Каждый день в {time}',
      sched_ran: 'Последний запуск: {time}',
      sched_failed: 'Последний запуск: {time}, не удался: {reason}',
      confirm_delete: 'Удалить «{name}»?',
      confirm_delete_flow: 'Удалить «{name}» и его расписания?',
      confirm_clear_audit: 'Очистить весь журнал?',
      opt_us_title: 'Скрипты для сайтов (.user.js)',
      opt_us_api_ok: 'Пользовательские скрипты включены. JavaScript выполняется на подходящих страницах.',
      opt_us_api_off: 'Включите «Allow User Scripts» для Not Simple MCP в chrome://extensions, тогда JavaScript будет запускаться при загрузке. CSS и DOM-правила работают уже сейчас.',
      opt_us_new_btn: 'Новый скрипт',
      opt_us_import_btn: 'Импорт .user.js',
      opt_us_editor_title: 'Редактировать скрипт',
      opt_us_name_label: 'Название',
      opt_us_matches_label: 'Сайты (шаблоны URL через запятую или с новой строки, напр. *://*.example.com/*)',
      opt_us_runat_label: 'Когда запускать',
      opt_us_world_label: 'Контекст',
      opt_us_js_label: 'JavaScript (работают заголовок // ==UserScript== и GM_*)',
      opt_us_css_label: 'Свой CSS (необязательно)',
      opt_us_save_btn: 'Сохранить скрипт',
      opt_us_export_btn: 'Экспорт .user.js',
      opt_native_title: 'Запускать хаб из Chrome',
      opt_native_desc: 'Тогда хаб работает ещё до запуска агента. Сначала подключите этот браузер и один раз выполните команду:',
      opt_native_used: 'Используется',
      opt_native_failed: 'Не используется, работает обычное соединение: {reason}',
      opt_mgmt_perm_title: 'Перезагрузка других распакованных расширений',
      opt_mgmt_perm_desc: 'Агенты смогут видеть и перезагружать ваши распакованные расширения.',
      opt_mgmt_perm_btn: 'Разрешить',
      opt_mgmt_perm_ok: 'Разрешено',

      // Questions of the security manager
      ask_page: 'странице',
      ask_more: 'ещё символов: {n}',
      ask_plan: 'План агента, сайтов: {n}',
      ask_page_tool: 'Вызов WebMCP-инструмента "{tool}" на {place}',
      ask_logpoint: 'Установка CDP Logpoint ({at})',
      ask_init_script: 'Внедрение initScript на {place}',
      ask_js: 'Выполнение JavaScript на {place}',
      ask_upload: 'Загрузка файла на {place}',
      ask_response: 'Чтение тела HTTP-ответа ({id})',
      ask_mock: 'Перехват/мок сети ({pattern})',
      ask_storage: 'Доступ к Cookies/Storage ({act}) на {place}',
      ask_context: 'Чтение контекста Chrome ({act})',
      ask_adopt: 'Взять вашу вкладку #{id}',
      ask_risky: 'Опасное действие на {place}: "{what}"',
      ask_input: 'Ввод ({act}) на {place}',
      ask_every_site: 'все сайты',
      ask_script_create: 'Добавить скрипт «{name}»: {scope}',
      ask_script_update: 'Изменить скрипт «{name}»: {scope}',
      ask_script_run_now: 'Запустить один раз скрипт «{name}»: {scope}',
      ask_script_delete: 'Удалить скрипт «{name}»: {scope}',
      ask_script_on: 'Включить скрипт «{name}»: {scope}',
      ask_script_off: 'Выключить скрипт «{name}»: {scope}',
      ask_site_change: 'Переход между доменами: {from} → {to}',
      ask_blank_page: 'пустая страница',
      ask_search_tabs: 'Поиск по тексту всех открытых вкладок',

      // Context menu
      menu_pick_element: 'Выбрать элемент для агента',
      menu_pick_region: 'Снять область для агента',
      menu_stickers: 'Оставить заметки на странице',
      menu_share_tab: 'Дать эту вкладку агенту',
      menu_record: 'Начать или остановить запись',
    },
  };

  let currentLang: Lang = 'en';
  let texts: Texts = DICT.en;
  const listeners = new Set<LangListener>();
  let storageBound = false;

  // The keys of the manifest and of copying have Command there.
  const isMac = globalThis.navigator?.platform.startsWith('Mac');
  const normalizeLang = (lang: unknown): Lang => (Object.hasOwn(LANGUAGES, String(lang)) ? (lang as Lang) : 'en');

  function use(lang: unknown, loaded?: Texts | null) {
    currentLang = normalizeLang(lang);
    texts = (DICT as Partial<Record<Lang, Texts>>)[currentLang] ?? loaded ?? DICT.en;
  }

  /** In one pass, so a value that looks like a placeholder stays as it is. */
  function t(key: string, vars: Record<string, unknown> = {}) {
    const text = texts[key] ?? DICT.en[key] ?? key;
    return (isMac ? text.replaceAll('Ctrl+', 'Cmd+') : text).replace(/\{(\w+)\}/g, (all, name) => (Object.hasOwn(vars, name) ? String(vars[name] ?? '') : all));
  }

  function applyDom(root: ParentNode = document) {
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
    for (const el of root.querySelectorAll<HTMLSelectElement>('[data-lang-select]')) el.value = currentLang;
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

  async function init(onChange?: LangListener) {
    if (typeof onChange === 'function') listeners.add(onChange);
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        const { nsmUiLang, nsmUiPack } = await chrome.storage.local.get<{ nsmUiLang?: string; nsmUiPack?: Texts }>(['nsmUiLang', 'nsmUiPack']);
        use(nsmUiLang, nsmUiPack);
        if (!storageBound && chrome.storage.onChanged) {
          storageBound = true;
          chrome.storage.onChanged.addListener((changes, area) => {
            if (area !== 'local' || !changes.nsmUiLang || normalizeLang(changes.nsmUiLang.newValue) === currentLang) return;
            use(changes.nsmUiLang.newValue, changes.nsmUiPack?.newValue as Texts | undefined);
            notifyListeners();
          });
        }
      }
    } catch {}
    notifyListeners();
    return currentLang;
  }

  async function setLang(lang: string) {
    const next = normalizeLang(lang);
    const loaded = next in DICT ? null : ((await (await fetch(chrome.runtime.getURL(`shared/locales/${next}.json`))).json()) as Texts);
    use(next, loaded);
    // A content script cannot read files of the extension: the texts are kept next to the choice.
    await chrome.storage.local.set({ nsmUiLang: next, nsmUiPack: loaded });
    notifyListeners();
    return next;
  }

  globalThis.NsmI18n = {
    LANGUAGES,
    DICT,
    getLang: () => currentLang,
    init,
    setLang,
    t,
    applyDom,
  };
})();

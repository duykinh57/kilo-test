/*******************************************************************************
 * KOREAN NEWS BOT - GOOGLE APPS SCRIPT
 * Bot tự động lấy tin từ báo Hàn, viết lại bằng Gemini AI, gửi vào Telegram
 * 
 * PHIÊN BẢN: Full Menu + Multi-Source + Image Prompt
 * 
 * TÍNH NĂNG:
 * - Lấy tin từ nhiều RSS báo Hàn (động, thêm được qua bot)
 * - Lọc theo chủ đề (động, thêm được qua bot)
 * - Dùng Gemini API viết lại tiếng Việt
 * - Gửi vào Telegram với Reply Keyboard đầy đủ
 * - Tạo prompt ảnh từ nội dung bài
 * - Log vào Google Sheets
 *******************************************************************************/

/*******************************************************************************
 * CONFIGURATION
 *******************************************************************************/
var CONFIG = {
  GEMINI_MODEL: 'gemini-2.5-flash',
  GEMINI_MAX_RETRIES: 3,
  TELEGRAM_TOKEN: PropertiesService.getScriptProperties().getProperty('TELEGRAM_BOT_TOKEN'),
  SHEET_ID: PropertiesService.getScriptProperties().getProperty('SHEET_ID'),
  DEFAULT_ARTICLE_COUNT: 5,
  
  // Default topics
  DEFAULT_TOPICS: {
    'congnghe': { name: '💻 Công nghệ/AI', keywords: ['AI', 'artificial intelligence', 'tech', 'technology', 'digital', 'smartphone', '5G', 'robot', 'automation', 'software', 'app', 'startup'] },
    'kinhte': { name: '💰 Kinh tế', keywords: ['economy', 'economic', 'trade', 'export', 'import', 'market', 'stock', 'finance', 'bank', 'company', 'business', 'investment', 'GDP', 'growth'] },
    'vanhoa': { name: '🎭 Văn hóa', keywords: ['culture', 'K-pop', 'drama', 'movie', 'film', 'music', 'art', 'festival', 'food', 'tourism', 'travel', 'heritage', 'tradition'] },
    'doisong': { name: '🏠 Đời sống', keywords: ['life', 'lifestyle', 'health', 'education', 'welfare', 'social', 'people', 'family', 'housing', 'environment'] },
    'thethao': { name: '⚽ Thể thao', keywords: ['sports', 'football', 'soccer', 'baseball', 'olympic', 'athlete', 'game', 'match', 'league'] },
    'giaitri': { name: '🎬 Giải trí', keywords: ['entertainment', 'celebrity', 'star', 'idol', 'show', 'concert', 'album', 'netflix'] },
    'chinhsach': { name: '⚖️ Chính sách/Pháp luật', keywords: ['policy', 'law', 'legal', 'government', 'regulation', 'bill', 'court', 'justice', 'legislation', 'reform', 'minister', 'ministry', 'assembly', 'election', 'political'] }
  },
  
  // Default sources - Updated with working RSS feeds
  DEFAULT_SOURCES: {
    // Nguồn chính thống, đáng tin cậy
    YONHAP: { name: '🇰🇷 Yonhap News', url: 'https://en.yna.co.kr/RSS/news.xml', priority: 1 },
    KOREATIMES: { name: '📰 Korea Times', url: 'https://www.koreatimes.co.kr/www/rss/rss.xml', priority: 2 },
    KOREAHERALD: { name: '📰 The Korea Herald', url: 'https://www.koreaherald.com/rss.xml', priority: 3 },
    
    // Nguồn công nghệ - dễ lấy, nhiều bài
    TECHCRUNCH_KR: { name: '💻 TechCrunch KR', url: 'https://techcrunch.com/category/korea/feed/', priority: 4 },
    KOREANSTARTUPS: { name: '🚀 Korean Startups', url: 'https://www.koreanstartups.org/feed/', priority: 5 },
    
    // Nguồn văn hóa/K-pop
    ALLKPOP: { name: '🎵 AllKpop', url: 'https://www.allkpop.com/rss.xml', priority: 6 },
    SOOMPI: { name: '🎭 Soompi', url: 'https://www.soompi.com/feed/', priority: 7 },
    
    // Nguồn dự phòng
    KBSWORLD: { name: '📺 KBS World', url: 'https://world.kbs.co.kr/rss/rss_news.htm', priority: 8 },
    ARIRANG: { name: '📡 Arirang News', url: 'https://www.arirang.com/rss/news.xml', priority: 9 }
  }
};

var SHEETS = {
  LOG: 'ArticleLog',
  USER_STATE: 'UserState',
  ERROR_LOG: 'ErrorLog',
  TOPICS: 'Topics',
  SOURCES: 'Sources',
  IMAGE_PROMPTS: 'ImagePrompts'
};

var topicsCache_ = null;
var sourcesCache_ = null;
var cacheTimestamp_ = 0;
var CACHE_TTL = 60000;

/*******************************************************************************
 * MAIN HANDLER
 *******************************************************************************/

function doGet(e) {
  // Trả về 200 OK ngay lập tức để tránh lỗi 302
  return ContentService.createTextOutput('✅ Korean News Bot đang chạy!')
    .setMimeType(ContentService.MimeType.TEXT);
}

/**
 * Health check endpoint - dùng để kiểm tra bot có hoạt động không
 */
function doGetHealth(e) {
  return ContentService.createTextOutput(JSON.stringify({
    status: 'ok',
    timestamp: new Date().toISOString(),
    version: '2.0'
  })).setMimeType(ContentService.MimeType.JSON);
}

// Global dedupe cache - tồn tại trong 1 lần execution
var PROCESSED_UPDATES = {};
var DEDUPE_TTL = 300000; // 5 phút

function doPost(e) {
  var updateId = null;
  
  // Log ngay lập tức khi nhận được request
  try {
    logWebhook_('N/A', 'doPost_called', { hasPostData: !!(e && e.postData), hasContents: !!(e && e.postData && e.postData.contents) }, 'received');
  } catch (logError) {
    // Ignore
  }
  
  try {
    // Kiểm tra cấu hình trước
    if (!CONFIG.TELEGRAM_TOKEN) {
      throw new Error('TELEGRAM_BOT_TOKEN chưa được cấu hình trong Script Properties');
    }
    
    // Parse dữ liệu từ webhook
    var rawData = e.postData.contents;
    var data = JSON.parse(rawData);
    
    updateId = data.update_id;
    
    // Log nhận được update
    try {
      logWebhook_(updateId, 'update_received', { type: data.callback_query ? 'callback' : 'message' }, 'ok');
    } catch (logError) {
      // Ignore
    }
    
    // DEDUPE: Kiểm tra trong PropertiesService (persistent giữa các lần gọi)
    if (updateId && isUpdateProcessed_(updateId)) {
      Logger.log('[DEDUPE] Update ' + updateId + ' already processed, skipping');
      return ContentService.createTextOutput('OK');
    }
    
    // Đánh dấu đã xử lý NGAY LẬP TỨC
    if (updateId) {
      markUpdateProcessed_(updateId);
      Logger.log('[DEDUPE] Marked update ' + updateId + ' as processed');
    }
    
    // Log vào sheet
    try {
      logWebhook_(updateId, 'received', { type: data.callback_query ? 'callback' : 'message' }, 'ok');
    } catch (logError) {
      // Ignore
    }
    
    // Xử lý callback từ inline keyboard
    if (data.callback_query) {
      var callbackQuery = data.callback_query;
      
      // Trả lời callback ngay để tránh "loading" trên button
      try {
        answerCallback_(callbackQuery.id);
      } catch (e) {
        // Ignore
      }
      
      // Xử lý
      try {
        handleCallback_(callbackQuery);
      } catch (callbackError) {
        logError_('handleCallback_', callbackError, { 
          callbackData: callbackQuery.data, 
          chatId: callbackQuery.message ? callbackQuery.message.chat.id : null 
        });
      }
      
      return ContentService.createTextOutput('OK');
    }
    
    // Xử lý message thông thường
    if (data.message && data.message.text) {
      var chatId = data.message.chat.id;
      var text = data.message.text.trim();
      var userId = data.message.from ? data.message.from.id : null;
      
      Logger.log('[MESSAGE] ChatId: ' + chatId + ', Text: ' + text);
      
      try {
        if (text.startsWith('/')) {
          handleCommand_(chatId, text, userId);
        } else {
          handleMenuSelection_(chatId, text, userId);
        }
      } catch (msgError) {
        logError_('handleMessage', msgError, { text: text, chatId: chatId, userId: userId });
      }
    }
    
    return ContentService.createTextOutput('OK');
  } catch (error) {
    var errorMsg = error ? error.message : 'Unknown error';
    var errorStack = error ? (error.stack || '') : '';
    Logger.log('[ERROR] doPost: ' + errorMsg);
    
    // Ghi chi tiết lỗi vào ErrorLog
    var fullDetails = '[Function] doPost\n';
    fullDetails += '[ErrorType] ' + (error ? error.name : 'Unknown') + '\n';
    fullDetails += '[Message] ' + errorMsg + '\n';
    fullDetails += '[Stack] ' + errorStack.substring(0, 800) + '\n';
    fullDetails += '[ExtraData] updateId: ' + updateId + ', rawData: ' + (e && e.postData ? e.postData.contents.substring(0, 200) : 'N/A');
    
    var sheet = getSheet_(SHEETS.ERROR_LOG);
    if (sheet) {
      sheet.appendRow([
        new Date(),
        'doPost',
        errorMsg,
        errorStack.substring(0, 500),
        fullDetails.substring(0, 1000)
      ]);
    }
    
    return ContentService.createTextOutput('OK');
  }
}

// ==================== CALLBACK HANDLER ====================

/*******************************************************************************
 * CALLBACK HANDLER
 *******************************************************************************/

function handleCallback_(callbackQuery) {
  var callbackId = callbackQuery.id;
  var data = callbackQuery.data;
  var chatId = callbackQuery.message ? callbackQuery.message.chat.id : null;
  var messageId = callbackQuery.message ? callbackQuery.message.message_id : null;
  var userId = callbackQuery.from ? callbackQuery.from.id : null;
  
  Logger.log('[CALLBACK] ID: ' + callbackId + ', Data: ' + data + ', Chat: ' + chatId + ', MsgID: ' + messageId);
  
  // Kiểm tra dữ liệu đầu vào
  if (!data) {
    Logger.log('[CALLBACK] Error: No callback data');
    return;
  }
  
  if (!chatId) {
    Logger.log('[CALLBACK] Error: No chat ID');
    return;
  }
  
  // Log callback vào sheet
  try {
    logCallback_(callbackId, data, chatId, 'start', 'processing');
  } catch (e) {
    // Ignore log errors
  }
  
  try {
    // ===== MENU CALLBACKS =====
    // Xử lý các callback từ inline keyboard menu
    if (data === 'menu_main' || data === 'back_main') {
      Logger.log('[CALLBACK] Handling menu_main');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendMainMenu_(chatId);
      logCallback_(callbackId, data, chatId, 'menu_main', 'success');
      return;
    }
    
    if (data === 'menu_fetch' || data === 'fetch_menu') {
      Logger.log('[CALLBACK] Handling menu_fetch');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendFetchMenu_(chatId);
      logCallback_(callbackId, data, chatId, 'menu_fetch', 'success');
      return;
    }
    
    if (data === 'menu_manage' || data === 'manage_menu') {
      Logger.log('[CALLBACK] Handling menu_manage');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendManageMenu_(chatId);
      logCallback_(callbackId, data, chatId, 'menu_manage', 'success');
      return;
    }
    
    if (data === 'menu_settings' || data === 'settings_menu') {
      Logger.log('[CALLBACK] Handling menu_settings');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendSettingsMenu_(chatId);
      logCallback_(callbackId, data, chatId, 'menu_settings', 'success');
      return;
    }
    
    if (data === 'menu_tools' || data === 'tools_menu') {
      Logger.log('[CALLBACK] Handling menu_tools');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendToolsMenu_(chatId);
      logCallback_(callbackId, data, chatId, 'menu_tools', 'success');
      return;
    }
    
    if (data === 'menu_help') {
      Logger.log('[CALLBACK] Handling menu_help');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendHelp_(chatId);
      logCallback_(callbackId, data, chatId, 'menu_help', 'success');
      return;
    }
    
    // HOME callback - Về trang chủ từ inline keyboard (xóa state và quay về menu chính)
    if (data === 'home') {
      Logger.log('[CALLBACK] Handling home');
      clearUserState_(userId);
      if (messageId) tgDeleteMessage_(chatId, messageId);
      tgSend_(chatId, '🏠 Đã về trang chủ. Tất cả thao tác đang thực hiện đã được hủy.', getMainMenuKeyboard_());
      sendMainMenu_(chatId);
      logCallback_(callbackId, data, chatId, 'home', 'success');
      return;
    }
    
    // Fetch menu callbacks
    if (data === 'fetch_now' || data === 'fetch_start') {
      Logger.log('[CALLBACK] Handling fetch_now');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      var state = getUserState_(userId);
      var count = (state && state.data && state.data.count) ? state.data.count : 2;
      var topic = (state && state.data && state.data.topic) ? state.data.topic : 'all';
      fetchAndSendArticles_(chatId, count, topic, 'all', userId);
      logCallback_(callbackId, data, chatId, 'fetch_now', 'success');
      return;
    }
    
    if (data === 'fetch_count' || data === 'select_count') {
      Logger.log('[CALLBACK] Handling fetch_count');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendCountMenu_(chatId);
      logCallback_(callbackId, data, chatId, 'fetch_count', 'success');
      return;
    }
    
    if (data === 'fetch_topic' || data === 'select_topic') {
      Logger.log('[CALLBACK] Handling fetch_topic');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      setUserState_(userId, 'select_topic_for_fetch', {});
      sendTopicSelectionMenu_(chatId);
      logCallback_(callbackId, data, chatId, 'fetch_topic', 'success');
      return;
    }
    
    if (data === 'fetch_source' || data === 'select_source') {
      Logger.log('[CALLBACK] Handling fetch_source');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      setUserState_(userId, 'select_source_for_fetch', {});
      sendSourceSelectionMenu_(chatId);
      logCallback_(callbackId, data, chatId, 'fetch_source', 'success');
      return;
    }
    
    // Quick fetch callbacks
    if (data.indexOf('quick_fetch_') === 0) {
      Logger.log('[CALLBACK] Handling quick_fetch');
      var parts = data.split('_');
      var count = parseInt(parts[2]) || 2;
      var topic = parts[3] || 'all';
      if (messageId) tgDeleteMessage_(chatId, messageId);
      fetchAndSendArticles_(chatId, count, topic, 'all', userId);
      logCallback_(callbackId, data, chatId, 'quick_fetch', 'success');
      return;
    }
    
    // Count selection callbacks
    if (data.indexOf('count_') === 0) {
      Logger.log('[CALLBACK] Handling count selection');
      var count = parseInt(data.replace('count_', ''));
      setUserState_(userId, 'select_topic_for_fetch', { count: count });
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendTopicSelectionMenu_(chatId);
      logCallback_(callbackId, data, chatId, 'count_select', 'success');
      return;
    }
    
    // Topic selection callbacks
    if (data.indexOf('topic_') === 0) {
      Logger.log('[CALLBACK] Handling topic selection');
      var topic = data.replace('topic_', '');
      var state = getUserState_(userId);
      var count = (state && state.data && state.data.count) ? state.data.count : 2;
      clearUserState_(userId);
      if (messageId) tgDeleteMessage_(chatId, messageId);
      fetchAndSendArticles_(chatId, count, topic, 'all', userId);
      logCallback_(callbackId, data, chatId, 'topic_select', 'success');
      return;
    }
    
    // Source selection callbacks
    if (data.indexOf('source_') === 0) {
      Logger.log('[CALLBACK] Handling source selection');
      var source = data.replace('source_', '');
      var state = getUserState_(userId);
      var count = (state && state.data && state.data.count) ? state.data.count : 2;
      var topic = (state && state.data && state.data.topic) ? state.data.topic : 'all';
      clearUserState_(userId);
      if (messageId) tgDeleteMessage_(chatId, messageId);
      fetchAndSendArticles_(chatId, count, topic, source, userId);
      logCallback_(callbackId, data, chatId, 'source_select', 'success');
      return;
    }
    
    // Settings callbacks
    if (data === 'settings_topics') {
      Logger.log('[CALLBACK] Handling settings_topics');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendTopicsManageMenu_(chatId);
      logCallback_(callbackId, data, chatId, 'settings_topics', 'success');
      return;
    }
    
    if (data === 'settings_sources') {
      Logger.log('[CALLBACK] Handling settings_sources');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendSourcesManageMenu_(chatId);
      logCallback_(callbackId, data, chatId, 'settings_sources', 'success');
      return;
    }
    
    if (data === 'settings_gemini') {
      Logger.log('[CALLBACK] Handling settings_gemini');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendGeminiConfigMenu_(chatId);
      logCallback_(callbackId, data, chatId, 'settings_gemini', 'success');
      return;
    }
    
    if (data === 'settings_image') {
      Logger.log('[CALLBACK] Handling settings_image');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendImageConfig_(chatId);
      logCallback_(callbackId, data, chatId, 'settings_image', 'success');
      return;
    }
    
    // Tools callbacks
    if (data === 'tools_test_gemini') {
      Logger.log('[CALLBACK] Handling tools_test_gemini');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      testGeminiAndNotify_(chatId);
      logCallback_(callbackId, data, chatId, 'tools_test_gemini', 'success');
      return;
    }
    
    if (data === 'tools_test_telegram') {
      Logger.log('[CALLBACK] Handling tools_test_telegram');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      testTelegramAndNotify_(chatId);
      logCallback_(callbackId, data, chatId, 'tools_test_telegram', 'success');
      return;
    }
    
    if (data === 'tools_test_all') {
      Logger.log('[CALLBACK] Handling tools_test_all');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      testAllAndNotify_(chatId);
      logCallback_(callbackId, data, chatId, 'tools_test_all', 'success');
      return;
    }
    
    if (data === 'tools_clear_cache') {
      Logger.log('[CALLBACK] Handling tools_clear_cache');
      clearCache_();
      if (messageId) tgDeleteMessage_(chatId, messageId);
      tgSend_(chatId, '🗑️ Đã xóa cache!', getToolsMenuKeyboard_());
      logCallback_(callbackId, data, chatId, 'tools_clear_cache', 'success');
      return;
    }
    
    if (data === 'tools_error_log') {
      Logger.log('[CALLBACK] Handling tools_error_log');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendErrorLog_(chatId);
      logCallback_(callbackId, data, chatId, 'tools_error_log', 'success');
      return;
    }
    
    // ===== MANAGE MENU CALLBACKS =====
    if (data === 'manage_today') {
      Logger.log('[CALLBACK] Handling manage_today');
      answerCallback_(callbackId, '📅 Đang lấy bài hôm nay...');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendTodayArticles_(chatId);
      logCallback_(callbackId, data, chatId, 'manage_today', 'success');
      return;
    }
    
    if (data === 'manage_posted') {
      Logger.log('[CALLBACK] Handling manage_posted');
      answerCallback_(callbackId, '✅ Đang lấy bài đã đăng...');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendPostedArticles_(chatId);
      logCallback_(callbackId, data, chatId, 'manage_posted', 'success');
      return;
    }
    
    if (data === 'manage_pending') {
      Logger.log('[CALLBACK] Handling manage_pending');
      answerCallback_(callbackId, '⏳ Đang lấy bài chưa đăng...');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      sendPendingArticles_(chatId);
      logCallback_(callbackId, data, chatId, 'manage_pending', 'success');
      return;
    }
    
    if (data === 'manage_search') {
      Logger.log('[CALLBACK] Handling manage_search');
      answerCallback_(callbackId, '🔍 Nhập từ khóa để tìm bài');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      setUserState_(userId, 'search_articles', {});
      tgSend_(chatId, '🔍 *TÌM KIẾM*\n\nNhập từ khóa (tiêu đề hoặc nội dung) để tìm bài:', getCancelKeyboard_());
      logCallback_(callbackId, data, chatId, 'manage_search', 'start');
      return;
    }
    
    if (data === 'manage_clear') {
      Logger.log('[CALLBACK] Handling manage_clear');
      answerCallback_(callbackId, '🗑️ Đang xóa lịch sử...');
      if (messageId) tgDeleteMessage_(chatId, messageId);
      clearArticleHistory_(chatId);
      logCallback_(callbackId, data, chatId, 'manage_clear', 'success');
      return;
    }
    
    // ===== ARTICLE ACTION CALLBACKS =====
    // Parse callback data cho các action trên bài viết
    var parts = data.split('_');
    var action = parts[0];
    var articleId = parts[1];
    
    Logger.log('[CALLBACK] Handling article action: ' + action + ', articleId: ' + articleId);
    
    switch(action) {
      case 'posted':
        markArticlePosted_(articleId);
        if (messageId) tgEditMessage_(chatId, messageId, callbackQuery.message.text + '\n\n✅ Đã đánh dấu: ĐÃ ĐĂNG');
        answerCallback_(callbackId, '✅ Đã đánh dấu đăng thành công!');
        logCallback_(callbackId, data, chatId, 'article_posted', 'success');
        break;
        
      case 'regen':
        answerCallback_(callbackId, '🔄 Đang viết lại bài...');
        regenerateArticleInline_(chatId, articleId);
        logCallback_(callbackId, data, chatId, 'article_regen', 'success');
        break;
        
      case 'skip':
        markArticleSkipped_(articleId);
        if (messageId) tgEditMessage_(chatId, messageId, callbackQuery.message.text + '\n\n❌ Đã đánh dấu: BỎ QUA');
        answerCallback_(callbackId, '❌ Đã bỏ qua bài viết');
        logCallback_(callbackId, data, chatId, 'article_skip', 'success');
        break;
        
      case 'img':
        answerCallback_(callbackId, '🖼️ Đang tạo prompt ảnh...');
        sendImagePrompt_(chatId, articleId);
        logCallback_(callbackId, data, chatId, 'article_img', 'success');
        break;
        
      default:
        Logger.log('[CALLBACK] Unhandled callback: ' + data);
        answerCallback_(callbackId, '❓ Không xác định được hành động');
        logCallback_(callbackId, data, chatId, 'unknown', 'unhandled');
    }
  } catch (error) {
    var errorMsg = error ? error.message : 'Unknown error';
    var errorStack = error ? (error.stack || '') : '';
    Logger.log('[CALLBACK] Error in handleCallback_: ' + errorMsg);
    Logger.log('[CALLBACK] Stack: ' + errorStack);
    
    // Ghi chi tiết lỗi vào ErrorLog
    var fullDetails = '[Function] handleCallback_\n';
    fullDetails += '[ErrorType] ' + (error ? error.name : 'Unknown') + '\n';
    fullDetails += '[Message] ' + errorMsg + '\n';
    fullDetails += '[Stack] ' + errorStack.substring(0, 800) + '\n';
    fullDetails += '[ExtraData] callbackId: ' + callbackId + ', data: ' + data + ', chatId: ' + chatId + ', userId: ' + userId;
    
    var sheet = getSheet_(SHEETS.ERROR_LOG);
    if (sheet) {
      sheet.appendRow([
        new Date(),
        'handleCallback_',
        errorMsg,
        errorStack.substring(0, 500),
        fullDetails.substring(0, 1000)
      ]);
    }
    
    try {
      logCallback_(callbackId, data, chatId, 'error', errorMsg);
    } catch (logError) {
      // Ignore
    }
    
    // Thông báo lỗi cho user
    try {
      tgSend_(chatId, '❌ Có lỗi xảy ra khi xử lý callback. Vui lòng thử lại sau.', getMainMenuKeyboard_());
    } catch (e) {
      // Ignore
    }
  }
}

function answerCallback_(callbackId, text) {
  try {
    var url = 'https://api.telegram.org/bot' + CONFIG.TELEGRAM_TOKEN + '/answerCallbackQuery';
    var payload = {
      callback_query_id: callbackId,
      show_alert: false
    };
    if (text) {
      payload.text = text;
    }
    var options = {
      method: 'POST',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    };
    UrlFetchApp.fetch(url, options);
  } catch (e) {
    Logger.log('[CALLBACK] Answer error: ' + e.message);
  }
}

function tgEditMessage_(chatId, messageId, newText) {
  try {
    var url = 'https://api.telegram.org/bot' + CONFIG.TELEGRAM_TOKEN + '/editMessageText';
    var options = {
      method: 'POST',
      contentType: 'application/json',
      payload: JSON.stringify({
        chat_id: chatId,
        message_id: messageId,
        text: newText,
        parse_mode: 'Markdown'
      }),
      muteHttpExceptions: true
    };
    UrlFetchApp.fetch(url, options);
  } catch (e) {
    Logger.log('[EDIT] Error: ' + e.message);
  }
}

function markArticlePosted_(articleId) {
  var sheet = getSheet_(SHEETS.LOG);
  if (!sheet) return;
  
  var data = sheet.getDataRange().getValues();
  for (var i = 1; i < data.length; i++) {
    if (data[i][1] === articleId) {
      sheet.getRange(i + 1, 6).setValue('posted');
      sheet.getRange(i + 1, 8).setValue(new Date());
      Logger.log('[MARK] Article ' + articleId + ' marked as POSTED');
      break;
    }
  }
}

function markArticleSkipped_(articleId) {
  var sheet = getSheet_(SHEETS.LOG);
  if (!sheet) return;
  
  var data = sheet.getDataRange().getValues();
  for (var i = 1; i < data.length; i++) {
    if (data[i][1] === articleId) {
      sheet.getRange(i + 1, 6).setValue('skipped');
      Logger.log('[MARK] Article ' + articleId + ' marked as SKIPPED');
      break;
    }
  }
}

function regenerateArticleInline_(chatId, articleId) {
  var sheet = getSheet_(SHEETS.LOG);
  if (!sheet) return;
  
  var data = sheet.getDataRange().getValues();
  var article = null;
  
  for (var i = 1; i < data.length; i++) {
    if (data[i][1] === articleId) {
      article = {
        title: data[i][3],
        source: data[i][2],
        url: data[i][4]
      };
      break;
    }
  }
  
  if (!article) {
    tgSend_(chatId, '❌ Không tìm thấy bài #' + articleId, getMainMenuKeyboard_());
    return;
  }
  
  tgSend_(chatId, '🔄 Đang viết lại bài #' + articleId + '...', null);
  
  var content = generateArticleContent_(article);
  
  // Update in sheet
  for (var i = 1; i < data.length; i++) {
    if (data[i][1] === articleId) {
      sheet.getRange(i + 1, 7).setValue(content.substring(0, 500));
      break;
    }
  }
  
  sendArticleWithActions_(chatId, articleId, content, article.url, article);
}

// ==================== COMMAND HANDLER ====================

function handleCommand_(chatId, command, userId) {
  try {
    Logger.log('[COMMAND] ' + command);
    
    switch(command) {
      case '/start':
      case '/menu':
        sendMainMenu_(chatId);
        break;
      case '/help':
        sendHelp_(chatId);
        break;
      case '/cancel':
        clearUserState_(userId);
        tgSend_(chatId, '❌ Đã hủy thao tác.', getMainMenuKeyboard_());
        break;
      default:
        tgSend_(chatId, '❌ Lệnh không hợp lệ. Dùng /menu để xem menu.', getMainMenuKeyboard_());
    }
  } catch (error) {
    logError_('handleCommand_', error, { command: command, chatId: chatId, userId: userId });
    tgSend_(chatId, '❌ Lỗi xử lý lệnh: ' + (error ? error.message : 'Unknown error'), getMainMenuKeyboard_());
  }
}

/*******************************************************************************
 * MENU HANDLER
 *******************************************************************************/

function handleMenuSelection_(chatId, text, userId) {
  try {
    // Kiểm tra đầu vào
    if (!chatId || !text) {
      Logger.log('[MENU] Error: Missing chatId or text');
      logError_('handleMenuSelection_', new Error('Missing chatId or text'), { chatId: chatId, text: text });
      return;
    }
    
    // Normalize input: remove any non-letter/number/space characters (including emojis and punctuation)
    var normalized = text.replace(/[^\p{L}\p{N}\s]/gu, '').trim().toLowerCase();
    Logger.log('[MENU] Raw text: "' + text + '" | Normalized: "' + normalized + '"');

    var state = getUserState_(userId);
    Logger.log('[MENU] ChatId: ' + chatId + ', UserId: ' + userId + ', State: ' + (state ? state.state : 'none'));
  
    // ========== MAIN MENU ==========
    if (normalized === 'lấy bài mới') {
      Logger.log('[MENU] → sendFetchMenu_');
      sendFetchMenu_(chatId);
      return;
    }
    
    if (normalized === 'quản lý bài viết') {
      Logger.log('[MENU] → sendManageMenu_');
      sendManageMenu_(chatId);
      return;
    }
    
    if (normalized === 'cài đặt hệ thống') {
      Logger.log('[MENU] → sendSettingsMenu_');
      sendSettingsMenu_(chatId);
      return;
    }
    
    if (normalized === 'công cụ test' || normalized === 'công cụ  test') {
      Logger.log('[MENU] → sendToolsMenu_');
      sendToolsMenu_(chatId);
      return;
    }
    
    if (normalized === 'trợ giúp') {
      Logger.log('[MENU] → sendHelp_');
      sendHelp_(chatId);
      return;
    }
    
    // ========== FETCH MENU ==========
    // Quick fetch buttons
    if (normalized === 'lấy nhanh 2 bài tất cả' || normalized === 'lấy nhanh 2 bài') {
      Logger.log('[MENU] → fetchAndSendArticles_ (2, all)');
      fetchAndSendArticles_(chatId, 2, 'all', 'all', userId);
      return;
    }
    
    if (normalized === 'lấy nhanh 2 bài công nghệ') {
      Logger.log('[MENU] → fetchAndSendArticles_ (2, congnghe)');
      fetchAndSendArticles_(chatId, 2, 'congnghe', 'all', userId);
      return;
    }
    
    if (normalized === 'lấy nhanh 2 bài kinh tế') {
      Logger.log('[MENU] → fetchAndSendArticles_ (2, kinhte)');
      fetchAndSendArticles_(chatId, 2, 'kinhte', 'all', userId);
      return;
    }
    
    if (normalized === 'lấy nhanh 2 bài văn hóa') {
      Logger.log('[MENU] → fetchAndSendArticles_ (2, vanhoa)');
      fetchAndSendArticles_(chatId, 2, 'vanhoa', 'all', userId);
      return;
    }
    
    if (normalized === 'lấy nhanh 2 bài chính sách') {
      Logger.log('[MENU] → fetchAndSendArticles_ (2, chinhsach)');
      fetchAndSendArticles_(chatId, 2, 'chinhsach', 'all', userId);
      return;
    }
    
    if (normalized.indexOf('chọn số lượng') === 0) {
      Logger.log('[MENU] → sendCountMenu_');
      sendCountMenu_(chatId);
      return;
    }
    
    if (normalized.indexOf('chọn chủ đề') === 0) {
      Logger.log('[MENU] → sendTopicSelectionMenu_');
      setUserState_(userId, 'select_topic_for_fetch', {});
      sendTopicSelectionMenu_(chatId);
      return;
    }
    
    if (normalized.indexOf('chọn nguồn tin') === 0) {
      Logger.log('[MENU] → sendSourceSelectionMenu_');
      setUserState_(userId, 'select_source_for_fetch', {});
      sendSourceSelectionMenu_(chatId);
      return;
    }
    
    // ========== COUNT MENU ==========
    if (/^\d+ bài$/.test(normalized)) {
      var count = parseInt(normalized.split(' ')[0]);
      Logger.log('[MENU] → Selected count: ' + count);
      setUserState_(userId, 'select_topic_for_fetch', { count: count });
      sendTopicSelectionMenu_(chatId);
      return;
    }
    
    // ========== TOPIC SELECTION ==========
    var topics = getTopics_();
    for (var key in topics) {
      var topicNameNorm = topics[key].name.replace(/[\p{Emoji_Presentation}\p{Emoji}\u200d]/gu, '').replace(/[^\p{L}\p{N}\s]/gu, '').trim().toLowerCase();
      if (normalized === topicNameNorm) {
        Logger.log('[MENU] → Selected topic: ' + key);
        var userState = getUserState_(userId);
        if (userState && userState.state === 'select_topic_for_fetch') {
          var count = userState.data.count || 5;
          clearUserState_(userId);
          fetchAndSendArticles_(chatId, count, key, 'all', userId);
        } else {
          tgSend_(chatId, '❌ Vui lòng chọn số lượng bài trước.', getFetchMenuKeyboard_());
        }
        return;
      }
    }
    
    if (normalized === 'tất cả chủ đề' || normalized === 'tat ca chu de') {
      Logger.log('[MENU] → Selected topic: all');
      var userState = getUserState_(userId);
      if (userState && userState.state === 'select_topic_for_fetch') {
        var count = userState.data.count || 5;
        clearUserState_(userId);
        fetchAndSendArticles_(chatId, count, 'all', 'all', userId);
      } else {
        tgSend_(chatId, '❌ Vui lòng chọn số lượng bài trước.', getFetchMenuKeyboard_());
      }
      return;
    }
    
    // ========== SOURCE SELECTION ==========
    var sources = getSources_();
    for (var key in sources) {
      var srcNameNorm = sources[key].name.replace(/[\p{Emoji_Presentation}\p{Emoji}\u200d]/gu, '').replace(/[^\p{L}\p{N}\s]/gu, '').trim().toLowerCase();
      if (normalized === srcNameNorm) {
        Logger.log('[MENU] → Selected source: ' + key);
        var userState = getUserState_(userId);
        if (userState && userState.state === 'select_source_for_fetch') {
          var count = userState.data.count || 5;
          var topic = userState.data.topic || 'all';
          clearUserState_(userId);
          fetchAndSendArticles_(chatId, count, topic, key, userId);
        } else {
          tgSend_(chatId, '❌ Vui lòng chọn số lượng và chủ đề trước.', getFetchMenuKeyboard_());
        }
        return;
      }
    }
    
    if (normalized === 'tất cả nguồn' || normalized === 'tat ca nguon') {
      Logger.log('[MENU] → Selected source: all');
      var userState = getUserState_(userId);
      if (userState && userState.state === 'select_source_for_fetch') {
        var count = userState.data.count || 5;
        var topic = userState.data.topic || 'all';
        clearUserState_(userId);
        fetchAndSendArticles_(chatId, count, topic, 'all', userId);
      } else {
        tgSend_(chatId, '❌ Vui lòng chọn số lượng và chủ đề trước.', getFetchMenuKeyboard_());
      }
      return;
    }
    
    // ========== MANAGE MENU ==========
    if (normalized === 'bài đang chờ đăng') {
      Logger.log('[MENU] → sendPendingArticles_');
      sendPendingArticles_(chatId);
      return;
    }
    
    if (normalized === 'bài đã đăng') {
      Logger.log('[MENU] → sendPostedArticles_');
      sendPostedArticles_(chatId);
      return;
    }
    
    if (normalized === 'bài đã bỏ qua') {
      Logger.log('[MENU] → sendSkippedArticles_');
      sendSkippedArticles_(chatId);
      return;
    }
    
    // bắt đầu tìm kiếm từ khóa
    if (normalized === 'tìm kiếm' || normalized.indexOf('tìm kiem') !== -1) {
      Logger.log('[MENU] → start search state');
      setUserState_(userId, 'search_articles', {});
      tgSend_(chatId, '🔍 Nhập từ khóa tìm bài:', getCancelKeyboard_());
      return;
    }
    
    if (normalized === 'viết lại bài cũ') {
      Logger.log('[MENU] → regenerate_article state');
      setUserState_(userId, 'regenerate_article', {});
      tgSend_(chatId, '🔄 Nhập ID bài muốn viết lại:', getCancelKeyboard_());
      return;
    }
    
    if (normalized === 'thống kê chi tiết') {
      Logger.log('[MENU] → sendDetailedStats_');
      sendDetailedStats_(chatId);
      return;
    }
    
    // ========== SETTINGS MENU ==========
    if (normalized === 'quản lý chủ đề') {
      Logger.log('[MENU] → sendTopicsManageMenu_');
      sendTopicsManageMenu_(chatId);
      return;
    }
    
    if (normalized === 'quản lý nguồn tin') {
      Logger.log('[MENU] → sendSourcesManageMenu_');
      sendSourcesManageMenu_(chatId);
      return;
    }
    
    if (normalized === 'cấu hình gemini') {
      Logger.log('[MENU] → sendGeminiConfigMenu_');
      sendGeminiConfigMenu_(chatId);
      return;
    }
    
    if (normalized === 'cấu hình ảnh') {
      Logger.log('[MENU] → sendImageConfig_');
      sendImageConfig_(chatId);
      return;
    }
    
    // ========== SETTINGS MENU - CÁC TÙY CHỌN MỚI ==========
    if (normalized === 'chọn báo hàn') {
      Logger.log('[MENU] → sendSourcesInfo_');
      sendSourcesInfo_(chatId);
      return;
    }
    
    if (normalized === 'từ khóa chủ đề') {
      Logger.log('[MENU] → sendTopicsInfo_');
      sendTopicsInfo_(chatId);
      return;
    }
    
    if (normalized === 'từ khóa cấm') {
      Logger.log('[MENU] → edit_banned state');
      setUserState_(userId, 'edit_banned', {});
      // show existing keywords if any
      var props = PropertiesService.getScriptProperties();
      var existing = props.getProperty('BANNED_KEYWORDS') || '';
      var msg = '🚫 *TỪ KHÓA CẤM*\n\n';
      msg += 'Nhập danh sách từ khóa (phân cách bằng dấu phẩy) để bot lọc, hoặc để trống để xóa.\n';
      if (existing) {
        msg += '\n_Từ khoá hiện tại:_ ' + existing;
      }
      tgSend_(chatId, msg, getCancelKeyboard_());
      return;
    }
    
    if (normalized.indexOf('thời gian') === 0 || normalized === 'thời gian 24h 48h') {
      Logger.log('[MENU] → Hours setting (WIP)');
      tgSend_(chatId, '⏰ *THỜI GIAN*\n\nTính năng đang phát triển.\n\nHiện tại bot lấy bài từ 24h gần nhất.', getSettingsMenuKeyboard_());
      return;
    }
    
    if (normalized === 'độ dài bài') {
      Logger.log('[MENU] → Article length (WIP)');
      tgSend_(chatId, '📝 *ĐỘ DÀI BÀI*\n\nTính năng đang phát triển.\n\nHiện tại bot tạo bài viết gồm:\n• 1 câu hook\n• 3-5 bullet points\n• 1 câu impact\n• 2-5 hashtags', getSettingsMenuKeyboard_());
      return;
    }
    
    if (normalized.indexOf('hashtag') === 0 || normalized === 'hashtag tùy chỉnh') {
      Logger.log('[MENU] → Custom hashtags (WIP)');
      tgSend_(chatId, '#️⃣ *HASHTAG TÙY CHỈNH*\n\nTính năng đang phát triển.\n\nHiện tại bot tự động tạo hashtag phù hợp với chủ đề bài viết.', getSettingsMenuKeyboard_());
      return;
    }
    
    // ========== GEMINI CONFIG MENU ==========
    if (normalized === 'xem danh sách key') {
      Logger.log('[MENU] → sendGeminiKeysList_');
      sendGeminiKeysList_(chatId);
      return;
    }
    
    if (normalized === 'thêm api key') {
      Logger.log('[MENU] → add_gemini_key state');
      setUserState_(userId, 'add_gemini_key', {});
      var message = '🤖 *THÊM API KEY*\n\n';
      message += 'Nhập API key mới (mỗi key 1 dòng, có thể thêm nhiều key cùng lúc):\n\n';
      message += 'Ví dụ:\n';
      message += '`AIzaSyA1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q7R8S9`\n\n';
      message += 'Hoặc thêm nhiều key (mỗi key 1 dòng):\n';
      message += '`AIzaSyA1B2C3...`\n';
      message += '`AIzaSyB2C3D4...`\n';
      message += '`AIzaSyC3D4E5...`';
      tgSend_(chatId, message, getCancelKeyboard_());
      return;
    }
    
    if (normalized === 'xóa api key') {
      Logger.log('[MENU] → delete_gemini_key state');
      setUserState_(userId, 'delete_gemini_key', {});
      tgSend_(chatId, '🗑️ *XÓA API KEY*\n\nNhập số thứ tự key muốn xóa (1, 2, 3...):\n\nXem danh sách trước bằng nút 📋 Xem danh sách key', getCancelKeyboard_());
      return;
    }
    
    if (normalized === 'test từng key') {
      Logger.log('[MENU] → testEachGeminiKey_');
      testEachGeminiKey_(chatId);
      return;
    }
    
    if (normalized === 'chuyển key tiếp theo') {
      Logger.log('[MENU] → rotateGeminiKey_');
      rotateGeminiKey_(chatId);
      return;
    }
    
    // ========== TOPICS MANAGE MENU ==========
    if (normalized === 'xem danh sách chủ đề') {
      Logger.log('[MENU] → sendTopicsInfo_');
      sendTopicsInfo_(chatId);
      return;
    }
    
    if (normalized === 'thêm chủ đề') {
      Logger.log('[MENU] → add_topic_name state');
      setUserState_(userId, 'add_topic_name', {});
      tgSend_(chatId, '🏷️ *THÊM CHỦ ĐỀ*\n\nBước 1/2: Nhập tên chủ đề (ví dụ: ⚽ Thể thao):', getCancelKeyboard_());
      return;
    }
    
    if (normalized === 'sửa chủ đề') {
      Logger.log('[MENU] → edit_topic state');
      setUserState_(userId, 'edit_topic', {});
      tgSend_(chatId, '✏️ *SỬA CHỦ ĐỀ*\n\nNhập ID chủ đề cần sửa (vd: congnghe):', getCancelKeyboard_());
      return;
    }
    
    if (normalized === 'xóa chủ đề') {
      Logger.log('[MENU] → delete_topic state');
      setUserState_(userId, 'delete_topic', {});
      tgSend_(chatId, '🗑️ *XÓA CHỦ ĐỀ*\n\nNhập ID chủ đề cần xóa:', getCancelKeyboard_());
      return;
    }
    
    // ========== SOURCES MANAGE MENU ==========
    if (normalized === 'xem danh sách nguồn') {
      Logger.log('[MENU] → sendSourcesInfo_');
      sendSourcesInfo_(chatId);
      return;
    }
    
    if (normalized === 'thêm nguồn mới') {
      Logger.log('[MENU] → add_source_name state');
      setUserState_(userId, 'add_source_name', {});
      tgSend_(chatId, '📰 *THÊM NGUỒN TIN*\n\nBước 1/3: Nhập tên nguồn tin (ví dụ: Korea Times):', getCancelKeyboard_());
      return;
    }
    
    if (normalized === 'sửa nguồn') {
      Logger.log('[MENU] → edit_source state');
      setUserState_(userId, 'edit_source', {});
      tgSend_(chatId, '✏️ *SỬA NGUỒN*\n\nNhập ID nguồn cần sửa (vd: YONHAP):', getCancelKeyboard_());
      return;
    }
    
    if (normalized === 'xóa nguồn') {
      Logger.log('[MENU] → delete_source state');
      setUserState_(userId, 'delete_source', {});
      tgSend_(chatId, '🗑️ *XÓA NGUỒN*\n\nNhập ID nguồn cần xóa:', getCancelKeyboard_());
      return;
    }
    
    if (normalized === 'bậttắt nguồn' || normalized.indexOf('bật tắt') === 0) {
      Logger.log('[MENU] → Bật/Tắt nguồn (WIP)');
      tgSend_(chatId, '▶️/⏸️ Tính năng đang phát triển...', getSourcesManageMenuKeyboard_());
      return;
    }
    
    // ========== TOOLS MENU ==========
    if (normalized === 'test gemini api') {
      Logger.log('[MENU] → testGeminiAndNotify_');
      testGeminiAndNotify_(chatId);
      return;
    }
    
    if (normalized === 'test rss từng nguồn' || normalized.indexOf('test rss') === 0) {
      Logger.log('[MENU] → sendTestRSSMenu_');
      sendTestRSSMenu_(chatId);
      return;
    }
    
    if (normalized === 'test telegram') {
      Logger.log('[MENU] → testTelegramAndNotify_');
      testTelegramAndNotify_(chatId);
      return;
    }
    
    if (normalized === 'test tất cả') {
      Logger.log('[MENU] → testAllAndNotify_');
      testAllAndNotify_(chatId);
      return;
    }
    
    if (normalized === 'xem log lỗi') {
      Logger.log('[MENU] → sendErrorLog_');
      sendErrorLog_(chatId);
      return;
    }
    
    if (normalized === 'xóa cache') {
      Logger.log('[MENU] → clearCache_');
      clearCache_();
      tgSend_(chatId, '🗑️ Đã xóa cache!', getToolsMenuKeyboard_());
      return;
    }
    
    // ========== NAVIGATION BUTTONS ==========
    // BACK/CANCEL BUTTON (match exact or partial words)
    if (normalized === 'quay lại' || normalized === 'hủy' || normalized === 'hủy bỏ' ||
        normalized.indexOf('quay lai') !== -1 || normalized.indexOf('huy') !== -1 ||
        normalized.indexOf('về trang chủ') !== -1 || normalized.indexOf('ve trang chu') !== -1) {
      Logger.log('[MENU] → Back to main menu');
      clearUserState_(userId);
      sendMainMenu_(chatId);
      return;
    }
    
    // HOME BUTTON - HỦY VỀ TRANG CHỦ (xóa state và quay về menu chính như /start)
    // Text "🏠 HỦY - VỀ TRANG CHỦ" sau khi normalize: "hủy về trang chủ"
    if (normalized === 'hủy về trang chủ' || normalized === 'về trang chủ' ||
        (normalized.indexOf('hủy') !== -1 && normalized.indexOf('trang chủ') !== -1)) {
      Logger.log('[MENU] → HOME: Clear state and return to main menu');
      clearUserState_(userId);
      tgSend_(chatId, '🏠 Đã về trang chủ. Tất cả thao tác đang thực hiện đã được hủy.', getMainMenuKeyboard_());
      sendMainMenu_(chatId);
      return;
    }
    
    // ========== HANDLE USER STATE INPUT ==========
    if (state) {
      Logger.log('[MENU] → handleStateInput_: ' + state.state);
      handleStateInput_(chatId, userId, text, state);
      return;
    }
    
    // ========== DEFAULT ==========
    Logger.log('[MENU] ⚠️ Unrecognized command: "' + normalized + '"');
    tgSend_(chatId, '❓ Không hiểu lệnh: "' + text + '"\nVui lòng chọn từ menu.', getMainMenuKeyboard_());
    
  } catch (error) {
    logError_('handleMenuSelection_', error, { chatId: chatId, text: text, userId: userId });
    tgSend_(chatId, '❌ Lỗi xử lý menu: ' + (error ? error.message : 'Unknown error'), getMainMenuKeyboard_());
  }
}

// ==================== STATE HANDLER ====================

function handleStateInput_(chatId, userId, text, state) {
  try {
    Logger.log('[STATE] Handling state: ' + state.state + ', input: ' + text);
    
    switch(state.state) {
    case 'add_topic_name':
      state.data.name = text;
      setUserState_(userId, 'add_topic_keywords', state.data);
      tgSend_(chatId, '📝 Bước 2/2: Nhập từ khóa, cách nhau bằng dấu phẩy (ví dụ: sports, football, soccer):', getCancelKeyboard_());
      break;
      
    case 'add_topic_keywords':
      state.data.keywords = text;
      var result = addTopic_(state.data.name, state.data.keywords);
      clearUserState_(userId);
      if (result) {
        tgSend_(chatId, '✅ Đã thêm chủ đề: ' + state.data.name + '\nTừ khóa: ' + state.data.keywords, getTopicsManageMenuKeyboard_());
      } else {
        tgSend_(chatId, '❌ Lỗi khi thêm chủ đề.', getTopicsManageMenuKeyboard_());
      }
      break;
      
    case 'add_source_name':
      state.data.name = text;
      setUserState_(userId, 'add_source_url', state.data);
      tgSend_(chatId, '📎 Bước 2/3: Nhập link RSS:', getCancelKeyboard_());
      break;
      
    case 'add_source_url':
      state.data.url = text;
      setUserState_(userId, 'add_source_priority', state.data);
      tgSend_(chatId, '🔢 Bước 3/3: Nhập độ ưu tiên (1-10, số nhỏ = ưu tiên cao):', getCancelKeyboard_());
      break;
      
    case 'add_source_priority':
      state.data.priority = parseInt(text) || 5;
      var result = addSource_(state.data.name, state.data.url, state.data.priority);
      clearUserState_(userId);
      if (result) {
        tgSend_(chatId, '✅ Đã thêm nguồn tin: ' + state.data.name + '\nURL: ' + state.data.url + '\nPriority: ' + state.data.priority, getSourcesManageMenuKeyboard_());
      } else {
        tgSend_(chatId, '❌ Lỗi khi thêm nguồn tin.', getSourcesManageMenuKeyboard_());
      }
      break;

    case 'edit_topic':
      var id = text.trim();
      var topics = getTopics_();
      if (!topics[id]) {
        tgSend_(chatId, '❌ Không tìm thấy chủ đề ID: ' + id, getTopicsManageMenuKeyboard_());
        clearUserState_(userId);
      } else {
        state.data.id = id;
        setUserState_(userId, 'edit_topic_keywords', state.data);
        tgSend_(chatId, '📝 Nhập danh sách từ khóa mới cho chủ đề "' + topics[id].name + '" (ngăn cách bằng dấu phẩy):', getCancelKeyboard_());
      }
      break;

    case 'edit_topic_keywords':
      var id = state.data.id;
      var result = updateTopicKeywords_(id, text);
      clearUserState_(userId);
      if (result) {
        tgSend_(chatId, '✅ Đã cập nhật từ khóa cho chủ đề ' + id, getTopicsManageMenuKeyboard_());
      } else {
        tgSend_(chatId, '❌ Lỗi khi cập nhật chủ đề.', getTopicsManageMenuKeyboard_());
      }
      break;

    case 'delete_topic':
      var id2 = text.trim();
      var resDel = deleteTopic_(id2);
      clearUserState_(userId);
      if (resDel) {
        tgSend_(chatId, '✅ Đã xóa chủ đề ' + id2, getTopicsManageMenuKeyboard_());
      } else {
        tgSend_(chatId, '❌ Không tìm thấy chủ đề hoặc lỗi khi xóa: ' + id2, getTopicsManageMenuKeyboard_());
      }
      break;

    case 'edit_source':
      var sid = text.trim();
      var sources = getSources_();
      if (!sources[sid]) {
        tgSend_(chatId, '❌ Không tìm thấy nguồn ID: ' + sid, getSourcesManageMenuKeyboard_());
        clearUserState_(userId);
      } else {
        state.data.id = sid;
        setUserState_(userId, 'edit_source_details', state.data);
        tgSend_(chatId, '📝 Nhập URL mới và độ ưu tiên mới (format: URL,priority) cho nguồn "' + sources[sid].name + '":', getCancelKeyboard_());
      }
      break;

    case 'edit_source_details':
      var sid2 = state.data.id;
      var parts = text.split(',').map(function(p){return p.trim();});
      var newUrl = parts[0] || '';
      var newPrio = parseInt(parts[1]);
      var r2 = updateSource_(sid2, newUrl, newPrio);
      clearUserState_(userId);
      if (r2) {
        tgSend_(chatId, '✅ Đã cập nhật nguồn ' + sid2, getSourcesManageMenuKeyboard_());
      } else {
        tgSend_(chatId, '❌ Lỗi khi cập nhật nguồn.', getSourcesManageMenuKeyboard_());
      }
      break;

    case 'delete_source':
      var sid3 = text.trim();
      var r3 = deleteSource_(sid3);
      clearUserState_(userId);
      if (r3) {
        tgSend_(chatId, '✅ Đã xóa nguồn ' + sid3, getSourcesManageMenuKeyboard_());
      } else {
        tgSend_(chatId, '❌ Không tìm thấy nguồn hoặc lỗi khi xóa: ' + sid3, getSourcesManageMenuKeyboard_());
      }
      break;
      
    case 'search_articles':
      // perform keyword search in article log
      searchArticles_(chatId, text);
      clearUserState_(userId);
      break;

    case 'edit_banned':
      var list = text.split(',').map(function(s){return s.trim().toLowerCase();}).filter(function(s){return s;});
      var props = PropertiesService.getScriptProperties();
      props.setProperty('BANNED_KEYWORDS', list.join(', '));
      clearUserState_(userId);
      tgSend_(chatId, '✅ Đã cập nhật từ khóa cấm: ' + (list.join(', ') || '<none>'), getSettingsMenuKeyboard_());
      break;

    case 'regenerate_article':
      regenerateArticleById_(chatId, text);
      clearUserState_(userId);
      break;
      
    case 'add_gemini_key':
      var result = addGeminiKeys_(text);
      clearUserState_(userId);
      if (result.success) {
        tgSend_(chatId, '✅ Đã thêm ' + result.added + ' key mới!\n\nTổng số key hiện tại: ' + result.total, getGeminiConfigMenuKeyboard_());
      } else {
        tgSend_(chatId, '❌ Lỗi: ' + result.error, getGeminiConfigMenuKeyboard_());
      }
      break;
      
    case 'delete_gemini_key':
      var result = deleteGeminiKey_(text);
      clearUserState_(userId);
      if (result.success) {
        tgSend_(chatId, '✅ Đã xóa key #' + result.deletedIndex + '\n\nKey đã xóa: ' + result.deletedKey.substring(0, 15) + '...\nTổng số key còn lại: ' + result.remaining, getGeminiConfigMenuKeyboard_());
      } else {
        tgSend_(chatId, '❌ Lỗi: ' + result.error, getGeminiConfigMenuKeyboard_());
      }
      break;
      
    default:
      clearUserState_(userId);
      tgSend_(chatId, '❌ Phiên làm việc đã hết hạn.', getMainMenuKeyboard_());
    }
  } catch (error) {
    logError_('handleStateInput_', error, { chatId: chatId, userId: userId, text: text, state: state });
    tgSend_(chatId, '❌ Lỗi xử lý trạng thái: ' + (error ? error.message : 'Unknown error'), getMainMenuKeyboard_());
  }
}

/*******************************************************************************
 * KEYBOARDS
 *******************************************************************************/

function getMainMenuKeyboard_() {
  return {
    keyboard: [
      ['🔄 LẤY BÀI MỚI'],
      ['📊 QUẢN LÝ BÀI VIẾT', '⚙️ CÀI ĐẶT HỆ THỐNG'],
      ['🔧 CÔNG CỤ & TEST', '❓ TRỢ GIÚP'],
      ['🏠 HỦY - VỀ TRANG CHỦ']
    ],
    resize_keyboard: true,
    one_time_keyboard: false
  };
}

// ========== MENU CON - TẤT CẢ ĐỀU CÓ NÚT 🏠 HỦY - VỀ TRANG CHỦ ==========

function getFetchMenuKeyboard_() {
  return {
    keyboard: [
      ['⚡ Lấy nhanh 2 bài - Tất cả'],
      ['⚡ Lấy nhanh 2 bài - Công nghệ', '⚡ Lấy nhanh 2 bài - Kinh tế'],
      ['⚡ Lấy nhanh 2 bài - Văn hóa', '⚡ Lấy nhanh 2 bài - Chính sách'],
      ['📋 Chọn số lượng...', '🏷️ Chọn chủ đề...'],
      ['📰 Chọn nguồn tin...'],
      ['🔙 Quay lại', '🏠 HỦY - VỀ TRANG CHỦ']
    ],
    resize_keyboard: true,
    one_time_keyboard: true
  };
}

function getCountMenuKeyboard_() {
  return {
    keyboard: [
      ['1 bài', '3 bài', '5 bài'],
      ['10 bài', '15 bài', '20 bài'],
      ['🔙 Quay lại', '🏠 HỦY - VỀ TRANG CHỦ']
    ],
    resize_keyboard: true,
    one_time_keyboard: true
  };
}

function getTopicSelectionKeyboard_() {
  var topics = getTopics_();
  var buttons = [];
  
  for (var key in topics) {
    buttons.push([topics[key].name]);
  }
  
  buttons.push(['🌟 Tất cả chủ đề']);
  buttons.push(['🔙 Quay lại', '🏠 HỦY - VỀ TRANG CHỦ']);
  
  return {
    keyboard: buttons,
    resize_keyboard: true,
    one_time_keyboard: true
  };
}

function getSourceSelectionKeyboard_() {
  var sources = getSources_();
  var buttons = [];
  
  for (var key in sources) {
    buttons.push([sources[key].name]);
  }
  
  buttons.push(['📡 Tất cả nguồn']);
  buttons.push(['🔙 Quay lại', '🏠 HỦY - VỀ TRANG CHỦ']);
  
  return {
    keyboard: buttons,
    resize_keyboard: true,
    one_time_keyboard: true
  };
}

function getManageMenuKeyboard_() {
  return {
    keyboard: [
      ['📜 Bài đang chờ đăng', '✅ Bài đã đăng'],
      ['❌ Bài đã bỏ qua', '🔄 Viết lại bài cũ'],
      ['📈 Thống kê chi tiết', '🔍 Tìm kiếm'],
      ['🔙 Quay lại', '🏠 HỦY - VỀ TRANG CHỦ']
    ],
    resize_keyboard: true,
    one_time_keyboard: true
  };
}

function getSettingsMenuKeyboard_() {
  return {
    keyboard: [
      ['🏷️ Quản lý chủ đề', '📰 Quản lý nguồn tin'],
      ['🤖 Cấu hình Gemini', '🖼️ Cấu hình ảnh'],
      ['📰 Danh sách nguồn', '🔍 Từ khóa chủ đề'],
      ['🚫 Từ khóa cấm', '⏰ Thời gian (24h, 48h...)'],
      ['📝 Độ dài bài', '#️⃣ Hashtag tùy chỉnh'],
      ['🔙 Quay lại', '🏠 HỦY - VỀ TRANG CHỦ']
    ],
    resize_keyboard: true,
    one_time_keyboard: true
  };
}

function getGeminiConfigMenuKeyboard_() {
  return {
    keyboard: [
      ['📋 Xem danh sách key', '➕ Thêm API key'],
      ['🗑️ Xóa API key', '🧪 Test từng key'],
      ['🔄 Chuyển key tiếp theo'],
      ['🔙 Quay lại', '🏠 HỦY - VỀ TRANG CHỦ']
    ],
    resize_keyboard: true,
    one_time_keyboard: true
  };
}

function getTopicsManageMenuKeyboard_() {
  return {
    keyboard: [
      ['📋 Xem danh sách chủ đề', '➕ Thêm chủ đề'],
      ['✏️ Sửa chủ đề', '🗑️ Xóa chủ đề'],
      ['🔙 Quay lại', '🏠 HỦY - VỀ TRANG CHỦ']
    ],
    resize_keyboard: true,
    one_time_keyboard: true
  };
}

function getSourcesManageMenuKeyboard_() {
  return {
    keyboard: [
      ['📋 Xem danh sách nguồn', '➕ Thêm nguồn mới'],
      ['✏️ Sửa nguồn', '🗑️ Xóa nguồn'],
      ['▶️/⏸️ Bật/Tắt nguồn'],
      ['🔙 Quay lại', '🏠 HỦY - VỀ TRANG CHỦ']
    ],
    resize_keyboard: true,
    one_time_keyboard: true
  };
}

function getToolsMenuKeyboard_() {
  return {
    keyboard: [
      ['🧪 Test Gemini API', '🧪 Test RSS (từng nguồn)'],
      ['🧪 Test Telegram', '🧪 Test tất cả'],
      ['📋 Xem log lỗi', '🗑️ Xóa cache'],
      ['🔙 Quay lại', '🏠 HỦY - VỀ TRANG CHỦ']
    ],
    resize_keyboard: true,
    one_time_keyboard: true
  };
}

function getCancelKeyboard_() {
  return {
    keyboard: [
      ['❌ Hủy', '🏠 HỦY - VỀ TRANG CHỦ']
    ],
    resize_keyboard: true,
    one_time_keyboard: true
  };
}

function getArticleActionKeyboard_(articleId) {
  return {
    inline_keyboard: [
      [
        { text: '✅ ĐÃ ĐĂNG', callback_data: 'posted_' + articleId },
        { text: '🔄 VIẾT LẠI', callback_data: 'regen_' + articleId },
        { text: '❌ BỎ QUA', callback_data: 'skip_' + articleId }
      ],
      [
        { text: '🖼️ PROMPT ẢNH', callback_data: 'img_' + articleId }
      ]
    ]
  };
}

/*******************************************************************************
 * MENU SENDERS
 *******************************************************************************/

// inline version of main menu (self-contained)
function sendMainMenu_(chatId) {
  if (!chatId) return;
  var token = CONFIG.TELEGRAM_TOKEN;
  if (!token) return;
  var text = "🤖 *KOREAN NEWS BOT*\n\n" +
             "Chọn chức năng bên dưới:\n\n" +
             "🔄 *Lấy bài mới* - Lấy bài từ báo Hàn\n" +
             "📊 *Quản lý bài* - Xem lịch sử & trạng thái\n" +
             "⚙️ *Cài đặt* - Tùy chỉnh nguồn tin & bài viết\n" +
             "🔧 *Công cụ* - Test kết nối & kiểm tra\n" +
             "❓ *Trợ giúp* - Hướng dẫn sử dụng";
  var inlineKeyboard = {
    inline_keyboard: [
      [
        { text: "🔄 LẤY BÀI MỚI", callback_data: "menu_fetch" },
        { text: "📊 QUẢN LÝ BÀI VIẾT", callback_data: "menu_manage" }
      ],
      [
        { text: "⚙️ CÀI ĐẶT HỆ THỐNG", callback_data: "menu_settings" },
        { text: "🔧 CÔNG CỤ & TEST", callback_data: "menu_tools" }
      ],
      [
        { text: "❓ TRỢ GIÚP", callback_data: "menu_help" }
      ]
    ]
  };

  // fallback reply keyboard so taps send normal text in case callbacks fail
  var replyKeyboard = {
    keyboard: [
      ["🔄 Lấy bài mới", "📊 Quản lý bài viết"],
      ["⚙️ Cài đặt hệ thống", "🔧 Công cụ & Test"],
      ["❓ Trợ giúp"]
    ],
    resize_keyboard: true,
    one_time_keyboard: false
  };

  // send inline keyboard first; if Telegram rejects it for some reason we fall back
  var res = tgSend_(chatId, text, inlineKeyboard);
  if (!res || !res.ok) {
    // inline failed (e.g. webhook issue), send reply keyboard instead
    tgSend_(chatId, text, replyKeyboard);
  }

}


// inline version
function sendFetchMenu_(chatId) {
  if (!chatId) return;
  var token = CONFIG.TELEGRAM_TOKEN;
  if (!token) return;
  var topics = getTopics_();
  var count = CONFIG.DEFAULT_ARTICLE_COUNT;
  var topic = 'Tất cả';
  try {
    var userProps = PropertiesService.getUserProperties();
    var lastStr = userProps.getProperty('last_fetch_' + chatId);
    if (lastStr) {
      var last = JSON.parse(lastStr);
      if (last.count) count = last.count;
      if (last.topic) topic = (topics[last.topic] ? topics[last.topic].name : last.topic);
    }
  } catch(e) {
    // ignore
  }
  var text = "🔄 *LẤY BÀI TỪ BÁO HÀN*\n\n" +
             "📊 Số lượng: " + count + " bài\n" +
             "📂 Chủ đề: " + topic + "\n\n" +
             "Chọn tùy chọn hoặc lấy ngay:";
  var keyboard = {
    inline_keyboard: [
      [{ text: "▶️ LẤY NGAY", callback_data: "fetch_now" }],
      [
        { text: "🔢 Chọn số lượng", callback_data: "fetch_count" },
        { text: "📂 Chọn chủ đề", callback_data: "fetch_topic" }
      ],
      [{ text: "⬅️ Quay lại", callback_data: "menu_main" }]
    ]
  };
  tgSend_(chatId, text, keyboard);
}


function sendCountMenu_(chatId) {
  if (!chatId) return;
  var token = CONFIG.TELEGRAM_TOKEN;
  if (!token) return;
  var text = "🔢 *CHỌN SỐ LƯỢNG BÀI*\n\n" +
             "Bạn muốn lấy bao nhiêu bài?";
  var keyboard = {
    inline_keyboard: [
      [
        { text: "1 bài", callback_data: "count_1" },
        { text: "3 bài", callback_data: "count_3" }
      ],
      [
        { text: "5 bài", callback_data: "count_5" },
        { text: "10 bài", callback_data: "count_10" }
      ],
      [{ text: "⬅️ Quay lại", callback_data: "menu_fetch" }]
    ]
  };
  tgSend_(chatId, text, keyboard);
}

function sendTopicSelectionMenu_(chatId) {
  if (!chatId) return;
  var token = CONFIG.TELEGRAM_TOKEN;
  if (!token) return;

  // Build inline keyboard from dynamic topics list
  var topics = getTopics_();
  var usr = getUserState_(chatId) || {};
  var selectedTopic = usr.selectedTopic || 'all';

  var buttons = [];
  // always include 'all' option first
  var isSelAll = selectedTopic === 'all';
  buttons.push([{ text: (isSelAll ? '✅ ' : '') + 'Tất cả', callback_data: 'topic_all' }]);

  for (var key in topics) {
    var name = topics[key].name;
    var isSel = key === selectedTopic;
    var label = (isSel ? '✅ ' : '') + name;
    buttons.push([{ text: label, callback_data: 'topic_' + key }]);
  }

  buttons.push([{ text: '⬅️ Xong', callback_data: 'menu_fetch' }]);

  var keyboard = { inline_keyboard: buttons };
  var text = "📂 *CHỌN CHỦ ĐỀ*\n\n";
  tgSend_(chatId, text, keyboard);
}

function sendSourceSelectionMenu_(chatId) {
  if (!chatId) return;
  var token = CONFIG.TELEGRAM_TOKEN;
  if (!token) return;

  // Provide a simple inline list of sources for fetching articles
  var sources = getSources_();
  var buttons = [];
  for (var key in sources) {
    buttons.push([{ text: sources[key].name, callback_data: 'source_' + key }]);
  }
  buttons.push([{ text: '⬅️ Quay lại', callback_data: 'menu_fetch' }]);

  var keyboard = { inline_keyboard: buttons };
  var text = "📰 *CHỌN NGUỒN TIN*\n\nChọn nguồn để lấy bài:";
  tgSend_(chatId, text, keyboard);
}

function sendManageMenu_(chatId) {
  if (!chatId) return;
  var token = CONFIG.TELEGRAM_TOKEN;
  if (!token) return;
  var todayCount = 0;
  try { todayCount = getTodayArticleCount(chatId); } catch(e) {}
  var text = "📊 *QUẢN LÝ BÀI*\n\n" +
             "📅 Hôm nay: " + todayCount + " bài đã lấy\n\n" +
             "Chọn chức năng:";
  var keyboard = { inline_keyboard: [
      [{ text: "📅 Bài hôm nay", callback_data: "manage_today" }],
      [
        { text: "✅ Bài đã đăng", callback_data: "manage_posted" },
        { text: "⏳ Bài chưa đăng", callback_data: "manage_pending" }
      ],
      [
        { text: "🔍 Tìm kiếm", callback_data: "manage_search" },
        { text: "🗑️ Xóa lịch sử", callback_data: "manage_clear" }
      ],
      [{ text: "⬅️ Quay lại", callback_data: "menu_main" }]
    ] };
  tgSend_(chatId, text, keyboard);
}

function sendSettingsMenu_(chatId) {
  if (!chatId) return;
  var token = CONFIG.TELEGRAM_TOKEN;
  if (!token) return;
  var text = "⚙️ *CÀI ĐẶT HỆ THỐNG*\n\n" +
             "Chọn chức năng từ menu bên dưới 👇";
  // Inline keyboard chỉ có nút quay lại - các chức năng chuyển sang Reply Keyboard
  var keyboard = { inline_keyboard: [
      [{ text: "⬅️ Quay lại", callback_data: "menu_main" }]
    ] };
  tgSend_(chatId, text, keyboard);
  // Gửi reply keyboard để user chọn chức năng
  tgSend_(chatId, "📋 *MENU CÀI ĐẶT*", getSettingsMenuKeyboard_());
}

function sendTopicsManageMenu_(chatId) {
  var message = '🏷️ *QUẢN LÝ CHỦ ĐỀ*\n\n';
  message += 'Chọn chức năng:';
  
  tgSend_(chatId, message, getTopicsManageMenuKeyboard_());
}

function sendSourcesManageMenu_(chatId) {
  var message = '📰 *QUẢN LÝ NGUỒN TIN*\n\n';
  message += 'Chọn chức năng:';
  
  tgSend_(chatId, message, getSourcesManageMenuKeyboard_());
}

function sendToolsMenu_(chatId) {
  if (!chatId) return;
  var token = CONFIG.TELEGRAM_TOKEN;
  if (!token) return;
  var text = "🔧 *CÔNG CỤ & KIỂM TRA*\n\n" +
             "Chọn công cụ:";
  var keyboard = { inline_keyboard: [
      [{ text: "🧪 Test kết nối", callback_data: "tools_test" }],
      [
        { text: "📋 Xem cấu hình", callback_data: "tools_config" },
        { text: "🔑 Gemini Keys", callback_data: "tools_keys" }
      ],
      [
        { text: "📤 Export log", callback_data: "tools_export" },
        { text: "🔄 Restart", callback_data: "tools_restart" }
      ],
      [{ text: "⬅️ Quay lại", callback_data: "menu_main" }]
    ] };
  tgSend_(chatId, text, keyboard);
}

function sendHelp_(chatId) {
  var message = 'ℹ️ *HƯỚNG DẪN SỬ DỤNG*\n\n';
  message += '*Lấy bài mới:*\n';
  message += '🔄 LẤY BÀI MỚI → chọn cách lấy\n\n';
  message += '*Quản lý bài:*\n';
  message += '📊 QUẢN LÝ BÀI VIẾT → xem lịch sử, tìm kiếm, đánh dấu, viết lại\n\n';
  message += '*Cài đặt:*\n';
  message += '⚙️ CÀI ĐẶT HỆ THỐNG → thêm/sửa/xóa chủ đề và nguồn tin\n\n';
  message += '*Lệnh:* /menu /help /cancel';
  
  tgSend_(chatId, message, getMainMenuKeyboard_());
}

// ==================== DYNAMIC TOPICS & SOURCES ====================

function getTopics_() {
  var now = new Date().getTime();
  if (topicsCache_ && (now - cacheTimestamp_) < CACHE_TTL) {
    return topicsCache_;
  }
  
  var topics = {};
  
  for (var key in CONFIG.DEFAULT_TOPICS) {
    topics[key] = CONFIG.DEFAULT_TOPICS[key];
  }
  
  var sheet = getSheet_(SHEETS.TOPICS);
  if (sheet) {
    var data = sheet.getDataRange().getValues();
    for (var i = 1; i < data.length; i++) {
      var id = data[i][0];
      var name = data[i][1];
      var keywords = data[i][2];
      var enabled = data[i][3];
      
      if (id && name && keywords && enabled !== false && enabled !== 'FALSE') {
        topics[id] = {
          name: name,
          keywords: keywords.split(',').map(function(k) { return k.trim(); })
        };
      }
    }
  }
  
  topicsCache_ = topics;
  cacheTimestamp_ = now;
  return topics;
}

function getSources_() {
  var now = new Date().getTime();
  if (sourcesCache_ && (now - cacheTimestamp_) < CACHE_TTL) {
    return sourcesCache_;
  }
  
  var sources = {};
  
  for (var key in CONFIG.DEFAULT_SOURCES) {
    sources[key] = CONFIG.DEFAULT_SOURCES[key];
  }
  
  var sheet = getSheet_(SHEETS.SOURCES);
  if (sheet) {
    var data = sheet.getDataRange().getValues();
    for (var i = 1; i < data.length; i++) {
      var id = data[i][0];
      var name = data[i][1];
      var url = data[i][2];
      var priority = data[i][3] || 5;
      var enabled = data[i][4];
      
      if (id && name && url && enabled !== false && enabled !== 'FALSE') {
        sources[id] = {
          name: name,
          url: url,
          priority: parseInt(priority) || 5
        };
      }
    }
  }
  
  sourcesCache_ = sources;
  cacheTimestamp_ = now;
  return sources;
}

function addTopic_(name, keywords) {
  try {
    var sheet = getSheet_(SHEETS.TOPICS);
    if (!sheet) return false;
    
    var id = name.toLowerCase().replace(/[^a-z0-9]/g, '_');
    
    sheet.appendRow([id, name, keywords, true]);
    
    topicsCache_ = null;
    
    Logger.log('[TOPICS] Added: ' + name + ' (ID: ' + id + ')');
    return true;
  } catch (error) {
    var errorMsg = error ? error.message : 'Unknown error';
    var errorStack = error ? (error.stack || '') : '';
    Logger.log('[ERROR] addTopic_: ' + errorMsg);
    
    // Ghi chi tiết lỗi vào ErrorLog
    var fullDetails = '[Function] addTopic_\n';
    fullDetails += '[ErrorType] ' + (error ? error.name : 'Unknown') + '\n';
    fullDetails += '[Message] ' + errorMsg + '\n';
    fullDetails += '[Stack] ' + errorStack.substring(0, 800) + '\n';
    fullDetails += '[ExtraData] name: ' + name + ', keywords: ' + keywords;
    
    var sheet = getSheet_(SHEETS.ERROR_LOG);
    if (sheet) {
      sheet.appendRow([
        new Date(),
        'addTopic_',
        errorMsg,
        errorStack.substring(0, 500),
        fullDetails.substring(0, 1000)
      ]);
    }
    
    return false;
  }
}

function addSource_(name, url, priority) {
  try {
    var sheet = getSheet_(SHEETS.SOURCES);
    if (!sheet) return false;
    
    var id = name.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    
    sheet.appendRow([id, name, url, priority, true]);
    
    sourcesCache_ = null;
    
    Logger.log('[SOURCES] Added: ' + name + ' (ID: ' + id + ')');
    return true;
  } catch (error) {
    var errorMsg = error ? error.message : 'Unknown error';
    var errorStack = error ? (error.stack || '') : '';
    Logger.log('[ERROR] addSource_: ' + errorMsg);
    
    // Ghi chi tiết lỗi vào ErrorLog
    var fullDetails = '[Function] addSource_\n';
    fullDetails += '[ErrorType] ' + (error ? error.name : 'Unknown') + '\n';
    fullDetails += '[Message] ' + errorMsg + '\n';
    fullDetails += '[Stack] ' + errorStack.substring(0, 800) + '\n';
    fullDetails += '[ExtraData] name: ' + name + ', url: ' + url + ', priority: ' + priority;
    
    var sheet = getSheet_(SHEETS.ERROR_LOG);
    if (sheet) {
      sheet.appendRow([
        new Date(),
        'addSource_',
        errorMsg,
        errorStack.substring(0, 500),
        fullDetails.substring(0, 1000)
      ]);
    }
    
    return false;
  }
}

// helpers for editing/deleting topics & sources
function deleteTopic_(id) {
  try {
    var sheet = getSheet_(SHEETS.TOPICS);
    if (!sheet || !id) return false;
    var data = sheet.getDataRange().getValues();
    for (var i = 1; i < data.length; i++) {
      if (data[i][0] === id) {
        sheet.deleteRow(i + 1);
        topicsCache_ = null;
        Logger.log('[TOPICS] Deleted: ' + id);
        return true;
      }
    }
    return false;
  } catch (e) {
    Logger.log('[ERROR] deleteTopic_: ' + e.message);
    return false;
  }
}

function updateTopicKeywords_(id, keywords) {
  try {
    var sheet = getSheet_(SHEETS.TOPICS);
    if (!sheet || !id) return false;
    var data = sheet.getDataRange().getValues();
    for (var i = 1; i < data.length; i++) {
      if (data[i][0] === id) {
        sheet.getRange(i + 1, 3).setValue(keywords);
        topicsCache_ = null;
        Logger.log('[TOPICS] Updated keywords for ' + id);
        return true;
      }
    }
    return false;
  } catch (e) {
    Logger.log('[ERROR] updateTopicKeywords_: ' + e.message);
    return false;
  }
}

function deleteSource_(id) {
  try {
    var sheet = getSheet_(SHEETS.SOURCES);
    if (!sheet || !id) return false;
    var data = sheet.getDataRange().getValues();
    for (var i = 1; i < data.length; i++) {
      if (data[i][0] === id) {
        sheet.deleteRow(i + 1);
        sourcesCache_ = null;
        Logger.log('[SOURCES] Deleted: ' + id);
        return true;
      }
    }
    return false;
  } catch (e) {
    Logger.log('[ERROR] deleteSource_: ' + e.message);
    return false;
  }
}

function updateSource_(id, url, priority) {
  try {
    var sheet = getSheet_(SHEETS.SOURCES);
    if (!sheet || !id) return false;
    var data = sheet.getDataRange().getValues();
    for (var i = 1; i < data.length; i++) {
      if (data[i][0] === id) {
        if (url) sheet.getRange(i + 1, 3).setValue(url);
        if (!isNaN(priority)) sheet.getRange(i + 1, 4).setValue(parseInt(priority));
        sourcesCache_ = null;
        Logger.log('[SOURCES] Updated: ' + id + ' url=' + url + ' prio=' + priority);
        return true;
      }
    }
    return false;
  } catch (e) {
    Logger.log('[ERROR] updateSource_: ' + e.message);
    return false;
  }
}

function clearCache_() {
  topicsCache_ = null;
  sourcesCache_ = null;
  cacheTimestamp_ = 0;
  Logger.log('[CACHE] Cleared');
}

// ==================== CORE FUNCTIONS ====================

function fetchAndSendArticles_(chatId, count, topic, source, userId) {
  // store last fetch parameters in UserProperties (persistent per user)
  if (userId) {
    try {
      var userProps = PropertiesService.getUserProperties();
      var obj = {count: count, topic: topic, source: source};
      userProps.setProperty('last_fetch_' + userId, JSON.stringify(obj));
    } catch(e) {}
  }

  var topics = getTopics_();
  var sources = getSources_();
  var topicName = topic === 'all' ? 'Tất cả' : (topics[topic] ? topics[topic].name : topic);
  var sourceName = source === 'all' ? 'Tất cả nguồn' : (sources[source] ? sources[source].name : source);
  
  Logger.log('[FETCH] Count: ' + count + ', Topic: ' + topic + ', Source: ' + source);
  
  tgSend_(chatId, '⏳ Đang lấy ' + count + ' bài...\nChủ đề: ' + topicName + '\nNguồn: ' + sourceName, getMainMenuKeyboard_());
  
  try {
    var articles = fetchRSSArticles_(count, topic, source);
    Logger.log('[FETCH] Found ' + articles.length + ' articles');
    
    if (articles.length === 0) {
      tgSend_(chatId, '❌ Không tìm thấy bài mới phù hợp.', getMainMenuKeyboard_());
      return;
    }
    
    for (var i = 0; i < articles.length; i++) {
      var article = articles[i];
      Logger.log('[FETCH] Processing ' + (i+1) + '/' + articles.length + ': ' + article.title.substring(0, 50));
      
      var content = generateArticleContent_(article);
      Logger.log('[FETCH] Content length: ' + content.length);
      
      var articleId = logArticle_(article, content);
      Logger.log('[FETCH] Article ID: ' + articleId);
      
      sendArticleWithActions_(chatId, articleId, content, article.url, article);
      
      if (i < articles.length - 1) {
        Utilities.sleep(1000);
      }
    }
    
    tgSend_(chatId, '✅ Đã gửi ' + articles.length + ' bài!\nBấm vào từng bài để chọn hành động.', getMainMenuKeyboard_());
    
  } catch (error) {
    var errorMsg = error ? error.message : 'Unknown error';
    var errorStack = error ? (error.stack || '') : '';
    Logger.log('[ERROR] fetchAndSendArticles_: ' + errorMsg);
    
    // Ghi chi tiết lỗi vào ErrorLog
    var fullDetails = '[Function] fetchAndSendArticles_\n';
    fullDetails += '[ErrorType] ' + (error ? error.name : 'Unknown') + '\n';
    fullDetails += '[Message] ' + errorMsg + '\n';
    fullDetails += '[Stack] ' + errorStack.substring(0, 800) + '\n';
    fullDetails += '[ExtraData] chatId: ' + chatId + ', count: ' + count + ', topic: ' + topic + ', source: ' + source + ', userId: ' + userId;
    
    var sheet = getSheet_(SHEETS.ERROR_LOG);
    if (sheet) {
      sheet.appendRow([
        new Date(),
        'fetchAndSendArticles_',
        errorMsg,
        errorStack.substring(0, 500),
        fullDetails.substring(0, 1000)
      ]);
    }
    
    tgSend_(chatId, '❌ Lỗi khi lấy bài: ' + errorMsg, getMainMenuKeyboard_());
  }
}

function fetchRSSArticles_(count, topic, sourceFilter) {
  var articles = [];
  var sources = getSources_();
  var sourceKeys = Object.keys(sources);
  
  // Shuffle source keys để đổi thứ tự ngẫu nhiên
  sourceKeys = shuffleArray_(sourceKeys);
  
  // If specific source requested
  if (sourceFilter && sourceFilter !== 'all') {
    if (sources[sourceFilter]) {
      sourceKeys = [sourceFilter];
    }
  }
  
  Logger.log('[RSS] Source order: ' + sourceKeys.map(k => sources[k].name).join(', '));
  
  // Mỗi bài từ một nguồn khác nhau
  var usedSources = [];
  var sourceIndex = 0;
  
  while (articles.length < count && sourceIndex < sourceKeys.length) {
    var sourceKey = sourceKeys[sourceIndex];
    var source = sources[sourceKey];
    
    // Bỏ qua nguồn đã dùng
    if (usedSources.indexOf(sourceKey) !== -1) {
      sourceIndex++;
      continue;
    }
    
    try {
      Logger.log('[RSS] Fetching from: ' + source.name + ' (bài ' + (articles.length + 1) + '/' + count + ')');
      
      var response = UrlFetchApp.fetch(source.url, {
        muteHttpExceptions: true,
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
        timeout: 15000 // 15 giây timeout
      });
      
      if (response.getResponseCode() !== 200) {
        Logger.log('[RSS] Error ' + response.getResponseCode() + ' for ' + source.name);
        sourceIndex++;
        continue;
      }
      
      var xml = response.getContentText();
      
      if (xml.indexOf('<!DOCTYPE html>') !== -1 || xml.indexOf('<html') !== -1) {
        Logger.log('[RSS] HTML response from ' + source.name);
        sourceIndex++;
        continue;
      }
      
      var document = XmlService.parse(xml);
      var root = document.getRootElement();
      
      var channel = root.getChild('channel');
      if (!channel) {
        sourceIndex++;
        continue;
      }
      
      var items = channel.getChildren('item');
      var foundArticle = false;
      
      for (var j = 0; j < items.length; j++) {
        var item = items[j];
        
        var title = getElementText_(item, 'title');
        var description = getElementText_(item, 'description');
        var link = getElementText_(item, 'link');
        var pubDate = getElementText_(item, 'pubDate');
        
        if (!title || !link) continue;
        if (isArticleProcessed_(link)) continue;
        if (topic !== 'all' && !matchesTopic_(title + ' ' + description, topic)) continue;
        if (containsSensitiveContent_(title + ' ' + description)) continue;
        
        articles.push({
          title: title,
          description: description,
          url: link,
          pubDate: pubDate,
          source: source.name
        });
        
        usedSources.push(sourceKey);
        foundArticle = true;
        Logger.log('[RSS] ✓ Found article from: ' + source.name);
        break; // Chỉ lấy 1 bài từ mỗi nguồn
      }
      
      if (!foundArticle) {
        Logger.log('[RSS] No suitable article from: ' + source.name);
      }
      
    } catch (error) {
      var errorMsg = error ? error.message : 'Unknown error';
      var errorStack = error ? (error.stack || '') : '';
      Logger.log('[RSS] Error from ' + source.name + ': ' + errorMsg);
      
      // Ghi chi tiết lỗi vào ErrorLog
      var fullDetails = '[Function] fetchRSSArticles_\n';
      fullDetails += '[ErrorType] ' + (error ? error.name : 'Unknown') + '\n';
      fullDetails += '[Message] ' + errorMsg + '\n';
      fullDetails += '[Stack] ' + errorStack.substring(0, 800) + '\n';
      fullDetails += '[ExtraData] source: ' + source.name + ', url: ' + source.url;
      
      var sheet = getSheet_(SHEETS.ERROR_LOG);
      if (sheet) {
        sheet.appendRow([
          new Date(),
          'fetchRSSArticles_',
          errorMsg,
          errorStack.substring(0, 500),
          fullDetails.substring(0, 1000)
        ]);
      }
    }
    
    sourceIndex++;
  }
  
  Logger.log('[RSS] Total articles found: ' + articles.length + ' from ' + usedSources.length + ' sources');
  return articles;
}

// Helper function để shuffle array
function shuffleArray_(array) {
  var shuffled = array.slice(); // Copy array
  for (var i = shuffled.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var temp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = temp;
  }
  return shuffled;
}

function generateArticleContent_(article) {
  try {
    Logger.log('[GEMINI] Generating for: ' + article.title.substring(0, 50));
    
    // Strip HTML tags từ title và description
    var cleanTitle = stripHtmlTags_(article.title);
    var cleanDescription = stripHtmlTags_(article.description);
    
    // Thử tối đa 3 lần để đảm bảo tiếng Việt
    for (var attempt = 1; attempt <= 3; attempt++) {
      Logger.log('[GEMINI] Attempt ' + attempt + '/3');
      
      var prompt = 'Bạn là biên tập viên tin tức người Việt Nam. NHIỆM VỤ: VIẾT LẠI bài báo tiếng Anh thành bài viết TIẾNG VIỆT 100%.\n\n';
      prompt += '⚠️⚠️⚠️ BẮT BUỘC - PHẢI LÀM ĐÚNG:\n';
      prompt += '1. VIẾT HOÀN TOÀN BẰNG TIẾNG VIỆT - KHÔNG MỘT CHỮ TIẾNG ANH NÀO\n';
      prompt += '2. Dịch ý và viết lại, KHÔNG copy dịch từng từ\n';
      prompt += '3. Dùng giọng văn báo chí Việt Nam (Tuổi Trẻ, VnExpress)\n';
      prompt += '4. Tất cả output phải là Unicode tiếng Việt có dấu\n\n';
      prompt += 'THÔNG TIN GỐC (tiếng Anh):\n';
      prompt += 'Tiêu đề: ' + cleanTitle + '\n';
      prompt += 'Mô tả: ' + cleanDescription + '\n\n';
      prompt += 'YÊU CẦU OUTPUT (TIẾNG VIỆT 100%):\n';
      prompt += '1. hook: 1 câu mở đầu hấp dẫn (max 120 ký tự)\n';
      prompt += '2. bullets: 3-5 ý chính bằng bullet points\n';
      prompt += '3. impact: 1 câu về ý nghĩa/tác động\n';
      prompt += '4. hashtags: 2-5 hashtag phù hợp (VD: #TinHànQuốc #Kpop)\n\n';
      prompt += '⚠️ KIỂM TRA TRƯỚC KHI TRẢ LỜI:\n';
      prompt += '- Nếu có bất kỳ chữ tiếng Anh nào → viết lại bằng tiếng Việt\n';
      prompt += '- Đảm bảo 100% là tiếng Việt có dấu\n\n';
      prompt += 'JSON format (chỉ tiếng Việt trong giá trị):\n';
      prompt += '{"hook": "...", "bullets": ["..."], "impact": "...", "hashtags": "#..."}';
      
      var response = callGemini_(prompt);
      
      if (!response) {
        Logger.log('[GEMINI] No response on attempt ' + attempt);
        if (attempt === 2) return createFallbackContent_(article);
        continue;
      }
      
      Logger.log('[GEMINI] Response attempt ' + attempt + ': ' + response.substring(0, 150));
      
      // Kiểm tra nếu response chủ yếu là tiếng Anh
      var englishWordCount = (response.match(/\b(the|is|are|was|were|have|has|had|will|would|could|should|may|might|can|this|that|these|those|with|from|about|into|through|during|before|after|above|below|between|under|again|further|then|once|here|there|when|where|why|how|all|any|both|each|few|more|most|other|some|such|no|nor|not|only|own|same|so|than|too|very|just|now|also|back|being|been|having|doing|saying|going|knowing|thinking|taking|seeing|coming|looking|using|finding|giving|telling|asking|working|feeling|trying|leaving|calling|becoming|staying|meaning|helping|showing|hearing|playing|running|moving|living|believing|bringing|happening|writing|providing|sitting|standing|losing|paying|meeting|including|continuing|learning|changing|leading|understanding|watching|following|stopping|creating|speaking|reading|spending|growing|opening|walking|offering|remembering|loving|considering|appearing|buying|waiting|serving|dying|sending|expecting|building|staying|falling|cutting|reaching|killing|remaining|suggesting|raising|passing|selling|requiring|reporting|deciding|pulling|returning|explaining|carrying|developing|hoping|driving|breaking|receiving|agreeing|supporting|removing|returning|describing|discussing|realizing|containing|checking|joining|pointing|suffering|causing|swinging|completing|referring|increasing|sharing|adding|suffering|claiming|replacing|answering|arguing|forgetting|warning|wondering|touching|attending|sleeping|throwing|shooting|accepting|solving|admitting|hitting|presenting|treating|beating|relating|shutting|attacking|escaping|filling|performing|replacing|demanding|storing|touching|selecting|bearing|wearing|breaking|operating|existing|pleasing|shaking|intending|dropping|folding|fixing|studying|pressing|recognizing|answering|wearing|flying|swimming|traveling|protecting|presenting|arguing|enabling|worrying|surrounding|introducing|relying|closing|identifying|finishing|entering|checking|referring|reducing|establishing|handling|revealing|beating|hanging|gathering|jumping|kicking|shooting|touching|pushing|attacking|helping|finding|driving|turning|moving|living|playing|paying|meeting|including|continuing|learning|changing|leading|understanding|watching|following|stopping|creating|speaking|reading|spending|growing|opening|walking|offering|remembering|loving|considering|appearing|buying|waiting|serving|dying|sending|expecting|building|staying|falling|cutting|reaching|killing|remaining|suggesting|raising|passing|selling|requiring|reporting|deciding|pulling|returning|explaining|carrying|developing|hoping|driving|breaking|receiving|agreeing|supporting|removing|returning|describing|discussing|realizing|containing|checking|joining|pointing|suffering|causing|swinging|completing|referring|increasing|sharing|adding|suffering|claiming|replacing|answering|arguing|forgetting|warning|wondering|touching|attending|sleeping|throwing|shooting|accepting|solving|admitting|hitting|presenting|treating|beating|relating|shutting|attacking|escaping|filling|performing|replacing|demanding|storing|touching|selecting|bearing|wearing|breaking|operating|existing|pleasing|shaking|intending|dropping|folding|fixing|studying|pressing|recognizing|answering|wearing|flying|swimming|traveling|protecting|presenting|arguing|enabling|worrying|surrounding|introducing|relying|closing|identifying|finishing|entering|checking|referring|reducing|establishing|handling|revealing|beating|hanging|gathering|jumping|kicking|shooting|touching|pushing|attacking)\b/gi) || []).length;
      var totalWordCount = response.split(/\s+/).length;
      var englishRatio = englishWordCount / totalWordCount;
      
      Logger.log('[GEMINI] English ratio: ' + englishRatio.toFixed(2) + ' (' + englishWordCount + '/' + totalWordCount + ')');
      
      // Nếu >30% là tiếng Anh, retry
      if (englishRatio > 0.3 && attempt === 1) {
        Logger.log('[GEMINI] Too much English, retrying with stronger prompt...');
        Utilities.sleep(1000);
        continue;
      }
      
      // Try parse JSON
      var jsonMatch = response.match(/\{[\s\S]*?\}/);
      if (jsonMatch) {
        try {
          var data = JSON.parse(jsonMatch[0]);
          Logger.log('[GEMINI] JSON parsed OK on attempt ' + attempt);
          return formatContent_(data, article);
        } catch (e) {
          Logger.log('[GEMINI] JSON parse error: ' + e.message);
        }
      }
      
      // Nếu không parse được JSON nhưng là tiếng Việt, dùng raw
      if (englishRatio <= 0.3 && response.length > 50) {
        Logger.log('[GEMINI] Using raw Vietnamese response');
        return '📰 ' + article.title + '\n\n' + response + '\n\n🔗 ' + article.url;
      }
      
      // Nếu là tiếng Anh và đã retry, dùng fallback
      if (englishRatio > 0.3 && attempt === 2) {
        Logger.log('[GEMINI] Still English after retry, using fallback');
        return createFallbackContent_(article);
      }
    }
    
    return createFallbackContent_(article);
    
  } catch (error) {
    var errorMsg = error ? error.message : 'Unknown error';
    var errorStack = error ? (error.stack || '') : '';
    Logger.log('[ERROR] generateArticleContent_: ' + errorMsg);
    
    // Ghi chi tiết lỗi vào ErrorLog
    var fullDetails = '[Function] generateArticleContent_\n';
    fullDetails += '[ErrorType] ' + (error ? error.name : 'Unknown') + '\n';
    fullDetails += '[Message] ' + errorMsg + '\n';
    fullDetails += '[Stack] ' + errorStack.substring(0, 800) + '\n';
    fullDetails += '[ExtraData] article.title: ' + (article ? article.title : 'N/A');
    
    var sheet = getSheet_(SHEETS.ERROR_LOG);
    if (sheet) {
      sheet.appendRow([
        new Date(),
        'generateArticleContent_',
        errorMsg,
        errorStack.substring(0, 500),
        fullDetails.substring(0, 1000)
      ]);
    }
    
    return createFallbackContent_(article);
  }
}

function createFallbackContent_(article) {
  return '📰 ' + article.title + '\n\n' +
         '📝 ' + (article.description ? article.description.substring(0, 200) : 'Không có mô tả') + '...\n\n' +
         'Nguồn: ' + article.source + '\n' +
         'Link: ' + article.url + '\n\n' +
         '#KoreanNews #TinHànQuốc';
}

function formatContent_(data, article) {
  var content = '';
  
  // Chỉ hiển thị hook (tiêu đề/tóm tắt chính)
  if (data.hook) {
    content += '🎯 *' + data.hook + '*\n\n';
  }
  
  // Nội dung chính - hiển thị trực tiếp bullets không có header
  if (data.bullets && data.bullets.length > 0) {
    for (var i = 0; i < data.bullets.length; i++) {
      content += '• ' + data.bullets[i] + '\n';
    }
    content += '\n';
  }
  
  // Hashtags ở cuối
  var customHashtags = PropertiesService.getScriptProperties().getProperty('CUSTOM_HASHTAGS');
  if (customHashtags) {
    content += customHashtags;
  } else if (data.hashtags) {
    content += data.hashtags;
  } else {
    content += '#KoreanNews #TinHànQuốc';
  }
  
  return content;
}

function sendArticleWithActions_(chatId, articleId, content, url, article) {
  // Tạo prompt ảnh trước
  var promptData = null;
  if (article) {
    promptData = generateImagePrompt_(article);
  }
  
  // Gộp tất cả vào 1 tin nhắn - Format dễ copy
  var message = '📋 *BÀI VIẾT ĐÃ SẴN SÀNG*\n\n';
  
  // Bài viết trong code block để dễ copy
  message += '```\n';
  message += content.replace(/\*/g, ''); // Bỏ markdown trong code block
  message += '\n```\n\n';
  
  // Thêm prompt ảnh vào cùng tin nhắn
  if (promptData) {
    message += '─────────────\n';
    message += '🎨 *PROMPT TẢO ẢNH*\n\n';
    message += '📝 *Tiếng Anh:*\n';
    message += '`' + (promptData.prompt_en || 'N/A').substring(0, 200) + '...`\n\n';
    message += '📝 *Tiếng Việt:*\n';
    message += '`' + (promptData.prompt_vi || 'N/A').substring(0, 200) + '...`\n\n';
    if (promptData.style) {
      message += '🎭 *Phong cách:* ' + promptData.style + '\n';
    }
    
    // Lưu vào sheet
    var imgSheet = getSheet_(SHEETS.IMAGE_PROMPTS);
    if (imgSheet) {
      imgSheet.appendRow([
        new Date(),
        articleId,
        article.title,
        promptData.prompt_en,
        promptData.prompt_vi,
        promptData.style
      ]);
    }
  }
  
  // Gửi 1 tin nhắn duy nhất
  tgSend_(chatId, message, getArticleActionKeyboard_(articleId));
}

// ==================== IMAGE PROMPT ====================

function generateImagePrompt_(article) {
  try {
    Logger.log('[IMAGE] Generating prompt for: ' + article.title.substring(0, 50));
    
    // Strip HTML tags
    var cleanTitle = stripHtmlTags_(article.title);
    var cleanDescription = stripHtmlTags_(article.description);
    
    var prompt = 'Bạn là chuyên gia tạo prompt ảnh AI cho GEMINI BANANA.\n\n';
    prompt += 'TIÊU ĐỀ: ' + cleanTitle + '\n';
    prompt += 'MÔ TẢ: ' + cleanDescription + '\n\n';
    prompt += 'YÊU CẦU TẠO PROMPT CHO GEMINI BANANA:\n';
    prompt += '1. Phân tích chủ đề chính của bài báo\n';
    prompt += '2. Tạo ảnh LIÊN QUAN TRỰC TIẾP đến nội dung\n';
    prompt += '3. Mô tả chi tiết: bối cảnh, đối tượng, hành động, màu sắc, ánh sáng\n';
    prompt += '4. Phong cách: photorealistic, documentary photography\n';
    prompt += '5. Thêm từ khóa: 8K, ultra detailed, cinematic lighting\n\n';
    prompt += '⚠️ BẮT BUỘC - WATERMARK TÍCH HỢP CHO GEMINI BANANA:\n';
    prompt += 'Gemini Banana có thể tạo TEXT trực tiếp trong ảnh.\n';
    prompt += 'BẮT BUỘC thêm text "Ảnh do AI tạo" ở GÓC DƯỚI PHẢI của ảnh.\n';
    prompt += '- Text: "Ảnh do AI tạo" (tiếng Việt có dấu)\n';
    prompt += '- Vị trí: Góc dưới phải (bottom right corner)\n';
    prompt += '- Độ trong suốt: 50% opacity\n';
    prompt += '- Màu chữ: Trắng hoặc đen tùy theo nền ảnh\n';
    prompt += '- Kích thước: Nhỏ, không che nội dung chính\n\n';
    prompt += 'Trả về JSON:\n';
    prompt += '{\n';
    prompt += '  "prompt_en": "Professional news photography about [topic]. Scene: [detailed scene]. At the bottom right corner, add small translucent text \\"AI Generated Image\\" in Vietnamese (\\"Ảnh do AI tạo\\"), 50% opacity, white or black text depending on background. 8K, photorealistic, documentary style, cinematic lighting, ultra detailed.",\n';
    prompt += '  "prompt_vi": "Ảnh nhiếp ảnh báo chí chuyên nghiệp về [chủ đề]. Bối cảnh: [mô tả chi tiết]. Ở góc dưới phải, thêm chữ nhỏ trong suốt \\"Ảnh do AI tạo\\", độ trong suốt 50%, chữ trắng hoặc đen tùy nền. 8K, chân thực, phong cách tài liệu, ánh sáng điện ảnh, siêu chi tiết.",\n';
    prompt += '  "style": "photorealistic documentary with integrated watermark",\n';
    prompt += '  "watermark": "Ảnh do AI tạo - tích hợp sẵn trong ảnh, góc dưới phải, 50% opacity"\n';
    prompt += '}';
    
    Logger.log('[IMAGE] Calling Gemini for image prompt...');
    var response = callGemini_(prompt, 'image_prompt');
    
    if (!response) {
      Logger.log('[IMAGE] No response from Gemini, using fallback');
      return createFallbackImagePrompt_(article);
    }
    
    Logger.log('[IMAGE] Gemini response: ' + response.substring(0, 200));
    
    // Try to extract JSON
    var jsonMatch = response.match(/\{[\s\S]*?\}/);
    if (jsonMatch) {
      try {
        var data = JSON.parse(jsonMatch[0]);
        Logger.log('[IMAGE] JSON parsed successfully');
        
        // Validate required fields
        if (!data.prompt_en || !data.prompt_vi) {
          Logger.log('[IMAGE] Missing required fields, using fallback');
          return createFallbackImagePrompt_(article);
        }
        
        return data;
      } catch (e) {
        Logger.log('[IMAGE] JSON parse error: ' + e.message);
      }
    }
    
    // If no JSON found, use fallback
    Logger.log('[IMAGE] No valid JSON found, using fallback');
    return createFallbackImagePrompt_(article);
    
  } catch (error) {
    var errorMsg = error ? error.message : 'Unknown error';
    var errorStack = error ? (error.stack || '') : '';
    Logger.log('[ERROR] generateImagePrompt_: ' + errorMsg);
    
    // Ghi chi tiết lỗi vào ErrorLog
    var fullDetails = '[Function] generateImagePrompt_\n';
    fullDetails += '[ErrorType] ' + (error ? error.name : 'Unknown') + '\n';
    fullDetails += '[Message] ' + errorMsg + '\n';
    fullDetails += '[Stack] ' + errorStack.substring(0, 800) + '\n';
    fullDetails += '[ExtraData] article.title: ' + (article ? article.title : 'N/A');
    
    var sheet = getSheet_(SHEETS.ERROR_LOG);
    if (sheet) {
      sheet.appendRow([
        new Date(),
        'generateImagePrompt_',
        errorMsg,
        errorStack.substring(0, 500),
        fullDetails.substring(0, 1000)
      ]);
    }
    
    return createFallbackImagePrompt_(article);
  }
}

function createFallbackImagePrompt_(article) {
  // Tạo prompt mặc định dựa trên tiêu đề bài báo
  var title = stripHtmlTags_(article.title || '');
  var description = stripHtmlTags_(article.description || '');
  var source = article.source || 'News';
  
  // Tạo prompt tiếng Anh
  var promptEn = 'Professional news photography about: ' + title.substring(0, 100) + '. ';
  promptEn += 'Scene: ' + description.substring(0, 150) + '. ';
  promptEn += 'Style: photorealistic, documentary photography, 8K, ultra detailed, cinematic lighting, professional composition. ';
  promptEn += 'No text in image.';
  
  // Tạo prompt tiếng Việt
  var promptVi = 'Ảnh nhiếp ảnh báo chí chuyên nghiệp về: ' + title.substring(0, 100) + '. ';
  promptVi += 'Bối cảnh: ' + description.substring(0, 150) + '. ';
  promptVi += 'Phong cách: chân thực, nhiếp ảnh tài liệu, 8K, siêu chi tiết, ánh sáng điện ảnh, bố cục chuyên nghiệp. ';
  promptVi += 'Không có chữ trong ảnh.';
  
  Logger.log('[IMAGE] Created fallback prompt');
  
  return {
    prompt_en: promptEn,
    prompt_vi: promptVi,
    style: 'photorealistic documentary photography'
  };
}

function sendImagePrompt_(chatId, articleId) {
  var sheet = getSheet_(SHEETS.LOG);
  if (!sheet) {
    tgSend_(chatId, '❌ Không tìm thấy bài viết.', getMainMenuKeyboard_());
    return;
  }
  
  var data = sheet.getDataRange().getValues();
  var article = null;
  
  for (var i = 1; i < data.length; i++) {
    if (data[i][1] === articleId) {
      article = {
        title: data[i][3],
        description: data[i][6],
        source: data[i][2],
        url: data[i][4]
      };
      break;
    }
  }
  
  if (!article) {
    tgSend_(chatId, '❌ Không tìm thấy bài #' + articleId, getMainMenuKeyboard_());
    return;
  }
  
  tgSend_(chatId, '🎨 Đang tạo prompt ảnh...', null);
  
  var promptData = generateImagePrompt_(article);
  
  if (!promptData) {
    tgSend_(chatId, '❌ Không thể tạo prompt ảnh.', getMainMenuKeyboard_());
    return;
  }
  
  var message = '🎨 *PROMPT TẠO ẢNH*\n\n';
  message += '📝 *Tiếng Anh:*\n';
  message += '```\n' + (promptData.prompt_en || 'N/A') + '\n```\n\n';
  message += '📝 *Tiếng Việt:*\n';
  message += '```\n' + (promptData.prompt_vi || 'N/A') + '\n```\n\n';
  if (promptData.style) {
    message += '🎭 *Phong cách:* ' + promptData.style + '\n\n';
  }
  message += '💡 *Gợi ý:* Dùng trên Midjourney, DALL-E, Leonardo AI...\n';
  message += '⚠️ *Lưu ý:* Không có text trong ảnh';
  
  tgSend_(chatId, message, getMainMenuKeyboard_());
  
  // Save to ImagePrompts sheet
  var imgSheet = getSheet_(SHEETS.IMAGE_PROMPTS);
  if (imgSheet) {
    imgSheet.appendRow([
      new Date(),
      articleId,
      article.title,
      promptData.prompt_en,
      promptData.prompt_vi,
      promptData.style
    ]);
  }
}

// ==================== GEMINI API ====================

/**
 * Call Gemini API - CHỈ dùng Gemini trực tiếp (KHÔNG qua Worker)
 * Worker dùng Cloudflare AI fallback viết tiếng Việt kém
 */
function callGemini_(prompt, task) {
  // LUÔN dùng Gemini trực tiếp để đảm bảo chất lượng tiếng Việt
  return callGeminiDirect_(prompt);
}

/**
 * Call Gemini API directly
 */
function callGeminiDirect_(prompt) {
  var props = PropertiesService.getScriptProperties();
  
  // Hỗ trợ cả GEMINI_API_KEY (số ít) và GEMINI_API_KEYS (số nhiều)
  var keysString = props.getProperty('GEMINI_API_KEYS') || props.getProperty('GEMINI_API_KEY') || '';
  var keys = keysString.split(',').map(function(k) { return k.trim(); }).filter(function(k) { return k; });
  
  if (keys.length === 0) {
    Logger.log('[GEMINI] ❌ No API keys found. Check GEMINI_API_KEY or GEMINI_API_KEYS in Script Properties');
    return null;
  }
  
  var currentIndex = parseInt(props.getProperty('GEMINI_KEY_INDEX') || '0');
  var attempts = 0;
  var maxAttempts = Math.min(keys.length, CONFIG.GEMINI_MAX_RETRIES);
  
  Logger.log('[GEMINI] Model: ' + CONFIG.GEMINI_MODEL + ', Keys: ' + keys.length + ', MaxAttempts: ' + maxAttempts);
  
  while (attempts < maxAttempts) {
    var apiKey = keys[currentIndex];
    
    // Log key prefix để debug (chỉ log 10 ký tự đầu)
    var keyPrefix = apiKey.substring(0, 10) + '...';
    Logger.log('[GEMINI] Attempt ' + (attempts + 1) + '/' + maxAttempts + ', Key[' + currentIndex + ']: ' + keyPrefix);
    
    try {
      var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + CONFIG.GEMINI_MODEL + ':generateContent?key=' + apiKey;
      
      var payload = {
        contents: [{
          parts: [{ text: prompt }]
        }],
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 2048,
          topP: 0.8,
          topK: 40
        }
      };
      
      var options = {
        method: 'POST',
        contentType: 'application/json',
        payload: JSON.stringify(payload),
        muteHttpExceptions: true,
        timeout: 45000 // 45 giây timeout cho Gemini API
      };
      
      var response = UrlFetchApp.fetch(url, options);
      var responseCode = response.getResponseCode();
      var responseText = response.getContentText();
      
      Logger.log('[GEMINI] Response Code: ' + responseCode);
      
      if (responseCode === 200) {
        var result = JSON.parse(responseText);
        
        if (result.candidates && result.candidates[0] && result.candidates[0].content) {
          var text = result.candidates[0].content.parts[0].text;
          Logger.log('[GEMINI] ✅ Success with key ' + currentIndex + ', text length: ' + text.length);
          return text;
        } else {
          Logger.log('[GEMINI] ⚠️ No candidates in response: ' + JSON.stringify(result).substring(0, 200));
        }
      } else if (responseCode === 400) {
        Logger.log('[GEMINI] ❌ 400 Bad Request: ' + responseText.substring(0, 300));
        // Model không tồn tại hoặc request sai
        return null;
      } else if (responseCode === 401 || responseCode === 403) {
        Logger.log('[GEMINI] ❌ ' + responseCode + ' Auth Error: API key invalid or expired');
        currentIndex = (currentIndex + 1) % keys.length;
        props.setProperty('GEMINI_KEY_INDEX', currentIndex.toString());
        attempts++;
        continue;
      } else if (responseCode === 429 || responseText.indexOf('quota') !== -1 || responseText.indexOf('exhausted') !== -1) {
        Logger.log('[GEMINI] ⚠️ Key ' + currentIndex + ' quota exhausted (429)');
        currentIndex = (currentIndex + 1) % keys.length;
        props.setProperty('GEMINI_KEY_INDEX', currentIndex.toString());
        attempts++;
        continue;
      } else if (responseCode === 500 || responseCode === 502 || responseCode === 503) {
        Logger.log('[GEMINI] ⚠️ Server error ' + responseCode + ', retrying...');
        Utilities.sleep(1000);
        attempts++;
        continue;
      }
      
      Logger.log('[GEMINI] ❌ Error ' + responseCode + ': ' + responseText.substring(0, 300));
      return null;
      
    } catch (error) {
      var errorMsg = error ? error.message : 'Unknown error';
      var errorStack = error ? (error.stack || '') : '';
      Logger.log('[GEMINI] ❌ Exception: ' + errorMsg);
      
      // Ghi chi tiết lỗi vào ErrorLog
      var fullDetails = '[Function] callGeminiDirect_\n';
      fullDetails += '[ErrorType] ' + (error ? error.name : 'Unknown') + '\n';
      fullDetails += '[Message] ' + errorMsg + '\n';
      fullDetails += '[Stack] ' + errorStack.substring(0, 800) + '\n';
      fullDetails += '[ExtraData] attempt: ' + attempts + ', keyIndex: ' + currentIndex;
      
      var sheet = getSheet_(SHEETS.ERROR_LOG);
      if (sheet) {
        sheet.appendRow([
          new Date(),
          'callGeminiDirect_',
          errorMsg,
          errorStack.substring(0, 500),
          fullDetails.substring(0, 1000)
        ]);
      }
      
      currentIndex = (currentIndex + 1) % keys.length;
      props.setProperty('GEMINI_KEY_INDEX', currentIndex.toString());
      attempts++;
    }
  }
  
  Logger.log('[GEMINI] ❌ All keys exhausted after ' + maxAttempts + ' attempts');
  return null;
}

// ==================== TELEGRAM API ====================

function tgDeleteMessage_(chatId, messageId) {
  try {
    var url = 'https://api.telegram.org/bot' + CONFIG.TELEGRAM_TOKEN + '/deleteMessage';
    
    var options = {
      method: 'POST',
      contentType: 'application/json',
      payload: JSON.stringify({
        chat_id: chatId,
        message_id: messageId
      }),
      muteHttpExceptions: true
    };
    
    UrlFetchApp.fetch(url, options);
  } catch (error) {
    // Không cần log lỗi xóa message
  }
}

function tgSend_(chatId, text, keyboard) {
  try {
    // Kiểm tra TELEGRAM_TOKEN
    if (!CONFIG.TELEGRAM_TOKEN) {
      Logger.log('[TG] Error: TELEGRAM_TOKEN not configured');
      return { ok: false, description: 'Token not configured' };
    }
    
    var url = 'https://api.telegram.org/bot' + CONFIG.TELEGRAM_TOKEN + '/sendMessage';
    
    var payload = {
      chat_id: chatId,
      text: text,
      parse_mode: 'Markdown'
    };
    
    if (keyboard) {
      payload.reply_markup = JSON.stringify(keyboard);
    }
    
    var options = {
      method: 'POST',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    };
    
    Logger.log('[TG] Sending message to chat: ' + chatId + ', payload: ' + JSON.stringify(payload));
    // also record payload to SendLog sheet for postmortem analysis
    try {
      var sendSheet = getSheet_('SendLog');
      if (!sendSheet) {
        var ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
        sendSheet = ss.insertSheet('SendLog');
        sendSheet.appendRow(['timestamp','chatId','text','payload']);
      }
      sendSheet.appendRow([new Date(), chatId, (text||'').substring(0,200), JSON.stringify(payload).substring(0,1000)]);
    } catch(e) {
      Logger.log('[TG] SendLog append error: ' + (e.message||e));
    }
    var response = UrlFetchApp.fetch(url, options);
    var responseCode = response.getResponseCode();
    var result = JSON.parse(response.getContentText());
    
    Logger.log('[TG] Response code: ' + responseCode + ', ok: ' + result.ok);
    
    if (!result.ok) {
      Logger.log('[TG] Error: ' + result.description);
    }
    
    return result;
    
  } catch (error) {
    var errorMsg = error ? error.message : 'Unknown error';
    var errorStack = error ? (error.stack || '') : '';
    Logger.log('[TG] Exception: ' + errorMsg);
    
    // Ghi chi tiết lỗi vào ErrorLog
    var fullDetails = '[Function] tgSend_\n';
    fullDetails += '[ErrorType] ' + (error ? error.name : 'Unknown') + '\n';
    fullDetails += '[Message] ' + errorMsg + '\n';
    fullDetails += '[Stack] ' + errorStack.substring(0, 800) + '\n';
    fullDetails += '[ExtraData] chatId: ' + chatId + ', textLength: ' + (text ? text.length : 0);
    
    var sheet = getSheet_(SHEETS.ERROR_LOG);
    if (sheet) {
      sheet.appendRow([
        new Date(),
        'tgSend_',
        errorMsg,
        errorStack.substring(0, 500),
        fullDetails.substring(0, 1000)
      ]);
    }
    
    return { ok: false, description: errorMsg };
  }
}

// ==================== USER STATE ====================

function getUserState_(userId) {
  var sheet = getSheet_(SHEETS.USER_STATE);
  if (!sheet) return null;
  
  var data = sheet.getDataRange().getValues();
  
  for (var i = data.length - 1; i >= 1; i--) {
    if (data[i][0] == userId) {
      return {
        userId: data[i][0],
        state: data[i][1],
        data: JSON.parse(data[i][2] || '{}'),
        timestamp: data[i][3]
      };
    }
  }
  
  return null;
}

function setUserState_(userId, state, data) {
  var sheet = getSheet_(SHEETS.USER_STATE);
  if (!sheet) return;
  
  sheet.appendRow([
    userId,
    state,
    JSON.stringify(data),
    new Date()
  ]);
}

function clearUserState_(userId) {
  var sheet = getSheet_(SHEETS.USER_STATE);
  if (!sheet) return;
  
  var data = sheet.getDataRange().getValues();
  
  for (var i = data.length - 1; i >= 1; i--) {
    if (data[i][0] == userId) {
      sheet.deleteRow(i + 1);
    }
  }
}

// ==================== LOGGING ====================

function logArticle_(article, content) {
  var sheet = getSheet_(SHEETS.LOG);
  if (!sheet) return null;
  
  var articleId = Utilities.getUuid().substring(0, 8);
  
  sheet.appendRow([
    new Date(),
    articleId,
    article.source,
    article.title,
    article.url,
    'pending',
    content.substring(0, 500),
    ''
  ]);
  
  return articleId;
}

function isArticleProcessed_(url) {
  var sheet = getSheet_(SHEETS.LOG);
  if (!sheet) return false;
  
  var data = sheet.getDataRange().getValues();
  
  for (var i = 1; i < data.length; i++) {
    if (data[i][4] === url) {
      return true;
    }
  }
  
  return false;
}

function logError_(functionName, error, extraData) {
  var errorMessage = error ? error.message : 'Unknown error';
  var errorStack = error ? (error.stack || '') : '';
  var errorName = error ? (error.name || 'Error') : 'Unknown';
  
  Logger.log('[ERROR] ' + functionName + ': ' + errorMessage);
  
  var sheet = getSheet_(SHEETS.ERROR_LOG);
  if (!sheet) return;
  
  // Tạo chi tiết lỗi đầy đủ
  var fullDetails = '';
  fullDetails += '[Function] ' + functionName + '\n';
  fullDetails += '[ErrorType] ' + errorName + '\n';
  fullDetails += '[Message] ' + errorMessage + '\n';
  fullDetails += '[Stack] ' + errorStack.substring(0, 800) + '\n';
  if (extraData) {
    fullDetails += '[ExtraData] ' + JSON.stringify(extraData).substring(0, 500);
  }
  
  var data = [
    new Date(),
    functionName,
    errorMessage,
    errorStack.substring(0, 500),
    fullDetails.substring(0, 1000) // Cột E - chi tiết đầy đủ
  ];
  
  try {
    sheet.appendRow(data);
  } catch (e) {
    Logger.log('[ERROR] Failed to log error to sheet: ' + e.message);
  }
}

function logWebhook_(updateId, type, data, status) {
  try {
    var sheet = getSheet_('WebhookLog');
    if (!sheet) return;
    
    var dataStr = data ? JSON.stringify(data).substring(0, 300) : '';
    
    sheet.appendRow([
      new Date(),
      updateId || '',
      type || '',
      dataStr,
      status || 'received'
    ]);
  } catch (e) {
    // Không log lỗi để tránh vòng lặp
  }
}

function logCallback_(callbackId, callbackData, chatId, action, result) {
  try {
    var sheet = getSheet_('CallbackLog');
    if (!sheet) return;
    
    sheet.appendRow([
      new Date(),
      callbackId || '',
      callbackData || '',
      chatId || '',
      action || '',
      result || 'processed'
    ]);
  } catch (e) {
    // Không log lỗi để tránh vòng lặp
  }
}

// ==================== HELPER FUNCTIONS ====================

function getSheet_(sheetName) {
  try {
    var ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    var sheet = ss.getSheetByName(sheetName);
    
    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
      
      if (sheetName === SHEETS.LOG) {
        sheet.appendRow(['Date', 'ArticleID', 'Source', 'Title', 'URL', 'Status', 'Content', 'PostedDate']);
      } else if (sheetName === SHEETS.USER_STATE) {
        sheet.appendRow(['UserID', 'State', 'Data', 'Timestamp']);
      } else if (sheetName === SHEETS.ERROR_LOG) {
        sheet.appendRow(['Date', 'Function', 'Error', 'Stack', 'FullDetails']);
      } else if (sheetName === SHEETS.TOPICS) {
        sheet.appendRow(['ID', 'Name', 'Keywords', 'Enabled']);
        for (var key in CONFIG.DEFAULT_TOPICS) {
          var topic = CONFIG.DEFAULT_TOPICS[key];
          sheet.appendRow([key, topic.name, topic.keywords.join(', '), true]);
        }
      } else if (sheetName === SHEETS.SOURCES) {
        sheet.appendRow(['ID', 'Name', 'URL', 'Priority', 'Enabled']);
        for (var key in CONFIG.DEFAULT_SOURCES) {
          var source = CONFIG.DEFAULT_SOURCES[key];
          sheet.appendRow([key, source.name, source.url, source.priority, true]);
        }
      } else if (sheetName === SHEETS.IMAGE_PROMPTS) {
        sheet.appendRow(['Date', 'ArticleID', 'Title', 'PromptEN', 'PromptVI', 'Style']);
      } else if (sheetName === 'WebhookLog') {
        sheet.appendRow(['Date', 'UpdateID', 'Type', 'Data', 'Status']);
      } else if (sheetName === 'CallbackLog') {
        sheet.appendRow(['Date', 'CallbackID', 'CallbackData', 'ChatID', 'Action', 'Result']);
      } else if (sheetName === 'PollingLog') {
        // Chỉ 2 cột: Date và Details (gộp tất cả thông tin)
        sheet.appendRow(['Date', 'Details']);
      } else if (sheetName === 'WebhookInfo') {
        sheet.appendRow(['Date', 'Status', 'URL', 'CustomCert', 'PendingUpdates', 'LastErrorDate', 'LastErrorMessage', 'MaxConnections', 'IP', 'FullResult']);
      }
    }
    
    return sheet;
    
  } catch (error) {
    var errorMsg = error ? error.message : 'Unknown error';
    var errorStack = error ? (error.stack || '') : '';
    Logger.log('[SHEET] Error: ' + errorMsg);
    
    // Ghi chi tiết lỗi vào ErrorLog
    var fullDetails = '[Function] getSheet_\n';
    fullDetails += '[ErrorType] ' + (error ? error.name : 'Unknown') + '\n';
    fullDetails += '[Message] ' + errorMsg + '\n';
    fullDetails += '[Stack] ' + errorStack.substring(0, 800) + '\n';
    fullDetails += '[ExtraData] sheetName: ' + sheetName + ', SHEET_ID: ' + (CONFIG.SHEET_ID ? 'configured' : 'missing');
    
    // Không thể dùng getSheet_ để ghi lỗi vì chính nó đang lỗi
    // Chỉ log ra console
    Logger.log('[ERROR DETAILS] ' + fullDetails.substring(0, 500));
    
    return null;
  }
}

function getElementText_(element, childName) {
  var child = element.getChild(childName);
  return child ? child.getText() : '';
}

function matchesTopic_(text, topic) {
  var topics = getTopics_();
  var topicData = topics[topic];
  if (!topicData) return false;
  
  var lowerText = text.toLowerCase();
  var keywords = topicData.keywords;
  var matchCount = 0;
  
  // Kiểm tra từ khóa của chủ đề hiện tại
  for (var i = 0; i < keywords.length; i++) {
    if (lowerText.indexOf(keywords[i].toLowerCase()) !== -1) {
      matchCount++;
    }
  }
  
  // Nếu không có match nào, return false
  if (matchCount === 0) return false;
  
  // Với chủ đề Chính sách, cần kiểm tra thêm để tránh nhầm với phim/truyện
  if (topic === 'chinhsach') {
    // Các từ khóa của chủ đề Giải trí/Văn hóa - nếu có thì không phải Chính sách
    var entertainmentKeywords = ['drama', 'movie', 'film', 'actor', 'actress', 'k-pop', 'kpop', 'idol', 'series', 'episode', 'tv show', 'entertainment', 'celebrity', 'star'];
    for (var j = 0; j < entertainmentKeywords.length; j++) {
      if (lowerText.indexOf(entertainmentKeywords[j]) !== -1) {
        Logger.log('[TOPIC] Rejected "chinhsach" - found entertainment keyword: ' + entertainmentKeywords[j]);
        return false;
      }
    }
    
    // Cần ít nhất 1 keyword chính sách rõ ràng
    return matchCount >= 1;
  }
  
  // Các chủ đề khác: cần ít nhất 1 keyword
  return matchCount >= 1;
}

function containsSensitiveContent_(text) {
  var sensitiveKeywords = [
    'death', 'die', 'killed', 'murder', 'suicide', 'accident', 'crash',
    'blood', 'violence', 'rape', 'sexual', 'nude', 'naked', 'porn',
    'terrorist', 'bomb', 'attack', 'war', 'kill', 'dead'
  ];
  
  // load custom banned keywords from properties (comma-separated)
  try {
    var props = PropertiesService.getScriptProperties();
    var custom = props.getProperty('BANNED_KEYWORDS') || '';
    if (custom) {
      custom.split(',').forEach(function(k) {
        var w = k.trim().toLowerCase();
        if (w && sensitiveKeywords.indexOf(w) === -1) sensitiveKeywords.push(w);
      });
    }
  } catch (e) {
    // ignore
  }
  
  var lowerText = text.toLowerCase();
  
  for (var i = 0; i < sensitiveKeywords.length; i++) {
    if (lowerText.indexOf(sensitiveKeywords[i]) !== -1) {
      return true;
    }
  }
  
  return false;
}

function formatDate_(date) {
  var day = date.getDate();
  var month = date.getMonth() + 1;
  var year = date.getFullYear();
  return day + '/' + month + '/' + year;
}

// Helper function để loại bỏ HTML tags
function stripHtmlTags_(text) {
  if (!text) return '';
  // Loại bỏ HTML tags
  var clean = text.replace(/<[^>]*>/g, ' ');
  // Loại bỏ khoảng trắng thừa
  clean = clean.replace(/\s+/g, ' ').trim();
  // Decode HTML entities cơ bản
  clean = clean.replace(/&nbsp;/g, ' ')
               .replace(/&/g, '&')
               .replace(/</g, '<')
               .replace(/>/g, '>')
               .replace(/"/g, '"')
               .replace(/'/g, "'");
  return clean;
}

// ==================== UPDATE ID DEDUPE (ANTI-SPAM) ====================
// Dùng PropertiesService để lưu trữ persistent giữa các lần gọi webhook

function isUpdateProcessed_(updateId) {
  try {
    var now = new Date().getTime();
    
    // Kiểm tra trong PropertiesService
    var props = PropertiesService.getScriptProperties();
    var key = 'dedupe_' + updateId;
    var value = props.getProperty(key);
    
    if (value) {
      var timestamp = parseInt(value);
      // Kiểm tra nếu còn trong thời gian TTL (5 phút)
      if (now - timestamp < DEDUPE_TTL) {
        Logger.log('[DEDUPE] Update ' + updateId + ' already processed (age: ' + Math.round((now - timestamp)/1000) + 's)');
        return true;
      } else {
        // Hết hạn, xóa đi
        props.deleteProperty(key);
      }
    }
    
    return false;
  } catch (e) {
    Logger.log('[DEDUPE] Error checking: ' + e.message);
    return false;
  }
}

function markUpdateProcessed_(updateId) {
  try {
    var now = new Date().getTime();
    
    // Lưu vào PropertiesService
    var props = PropertiesService.getScriptProperties();
    var key = 'dedupe_' + updateId;
    props.setProperty(key, now.toString());
    
    Logger.log('[DEDUPE] Marked update ' + updateId + ' as processed');
  } catch (e) {
    Logger.log('[DEDUPE] Error marking: ' + e.message);
  }
}

function clearDedupeCache() {
  try {
    var props = PropertiesService.getScriptProperties();
    var allProps = props.getProperties();
    var deleted = 0;
    
    for (var key in allProps) {
      if (key.indexOf('dedupe_') === 0) {
        props.deleteProperty(key);
        deleted++;
      }
    }
    
    Logger.log('[DEDUPE] Cleared ' + deleted + ' entries');
  } catch (e) {
    Logger.log('[DEDUPE] Error clearing: ' + e.message);
  }
}

// ==================== MANAGE FUNCTIONS ====================

function sendPendingArticles_(chatId) {
  var sheet = getSheet_(SHEETS.LOG);
  if (!sheet) {
    tgSend_(chatId, '❌ Không thể đọc dữ liệu.', getMainMenuKeyboard_());
    return;
  }
  
  var data = sheet.getDataRange().getValues();
  var pending = [];
  
  for (var i = 1; i < data.length; i++) {
    if (data[i][5] === 'pending') {
      pending.push(data[i]);
    }
  }
  
  if (pending.length === 0) {
    tgSend_(chatId, '📭 Không có bài nào đang chờ.', getManageMenuKeyboard_());
    return;
  }
  
  var message = '📜 *BÀI ĐANG CHỜ ĐĂNG* (' + pending.length + ' bài)\n\n';
  
  for (var i = 0; i < Math.min(pending.length, 10); i++) {
    message += '⏳ #' + pending[i][1] + ': ' + pending[i][3].substring(0, 30) + '...\n';
    message += '   Nguồn: ' + pending[i][2] + '\n\n';
  }
  
  tgSend_(chatId, message, getManageMenuKeyboard_());
}

// simple keyword search within article log
function searchArticles_(chatId, query) {
  if (!chatId) return;
  var sheet = getSheet_(SHEETS.LOG);
  if (!sheet) {
    tgSend_(chatId, '❌ Không thể truy cập dữ liệu.', getManageMenuKeyboard_());
    return;
  }
  var data = sheet.getDataRange().getValues();
  var results = [];
  var lower = (query || '').toLowerCase();
  for (var i = 1; i < data.length; i++) {
    var title = (data[i][3] || '').toString();
    var content = (data[i][6] || '').toString();
    if (title.toLowerCase().indexOf(lower) !== -1 || content.toLowerCase().indexOf(lower) !== -1) {
      results.push(data[i]);
    }
  }
  if (results.length === 0) {
    tgSend_(chatId, '🔍 Không tìm thấy bài nào với từ khóa: ' + query, getManageMenuKeyboard_());
    return;
  }
  var message = '🔍 *KẾT QUẢ TÌM KIẾM* (' + results.length + ' bài)\n\n';
  for (var j = 0; j < Math.min(results.length, 10); j++) {
    var r = results[j];
    message += '• #' + r[1] + ': ' + r[3].substring(0, 40) + '...\n';
    message += '   Trạng thái: ' + r[5] + '\n';
    message += '   URL: ' + r[4] + '\n\n';
  }
  tgSend_(chatId, message, getManageMenuKeyboard_());
}

function sendPostedArticles_(chatId) {
  var sheet = getSheet_(SHEETS.LOG);
  if (!sheet) {
    tgSend_(chatId, '❌ Không thể đọc dữ liệu.', getMainMenuKeyboard_());
    return;
  }
  
  var data = sheet.getDataRange().getValues();
  var posted = [];
  
  for (var i = 1; i < data.length; i++) {
    if (data[i][5] === 'posted') {
      posted.push(data[i]);
    }
  }
  
  if (posted.length === 0) {
    tgSend_(chatId, '📭 Chưa có bài nào đã đăng.', getManageMenuKeyboard_());
    return;
  }
  
  var message = '✅ *BÀI ĐÃ ĐĂNG* (' + posted.length + ' bài)\n\n';
  
  for (var i = posted.length - 1; i >= Math.max(1, posted.length - 10); i--) {
    message += '✅ #' + posted[i][1] + ': ' + posted[i][3].substring(0, 30) + '...\n';
    message += '   Ngày đăng: ' + posted[i][7] + '\n\n';
  }
  
  tgSend_(chatId, message, getManageMenuKeyboard_());
}

function sendSkippedArticles_(chatId) {
  var sheet = getSheet_(SHEETS.LOG);
  if (!sheet) {
    tgSend_(chatId, '❌ Không thể đọc dữ liệu.', getMainMenuKeyboard_());
    return;
  }
  
  var data = sheet.getDataRange().getValues();
  var skipped = [];
  
  for (var i = 1; i < data.length; i++) {
    if (data[i][5] === 'skipped') {
      skipped.push(data[i]);
    }
  }
  
  if (skipped.length === 0) {
    tgSend_(chatId, '📭 Không có bài nào đã bỏ qua.', getManageMenuKeyboard_());
    return;
  }
  
  var message = '❌ *BÀI ĐÃ BỎ QUA* (' + skipped.length + ' bài)\n\n';
  
  for (var i = 0; i < Math.min(skipped.length, 10); i++) {
    message += '❌ #' + skipped[i][1] + ': ' + skipped[i][3].substring(0, 30) + '...\n';
    message += '   Nguồn: ' + skipped[i][2] + '\n\n';
  }
  
  tgSend_(chatId, message, getManageMenuKeyboard_());
}

function regenerateArticleById_(chatId, articleId) {
  var sheet = getSheet_(SHEETS.LOG);
  if (!sheet) {
    tgSend_(chatId, '❌ Không thể đọc dữ liệu.', getMainMenuKeyboard_());
    return;
  }
  
  var data = sheet.getDataRange().getValues();
  var article = null;
  var rowIndex = -1;
  
  for (var i = 1; i < data.length; i++) {
    if (data[i][1] === articleId) {
      article = {
        title: data[i][3],
        source: data[i][2],
        url: data[i][4]
      };
      rowIndex = i;
      break;
    }
  }
  
  if (!article) {
    tgSend_(chatId, '❌ Không tìm thấy bài #' + articleId, getMainMenuKeyboard_());
    return;
  }
  
  tgSend_(chatId, '🔄 Đang viết lại bài #' + articleId + '...', null);
  
  var content = generateArticleContent_(article);
  
  // Update in sheet
  if (rowIndex > 0) {
    sheet.getRange(rowIndex + 1, 7).setValue(content.substring(0, 500));
  }
  
  sendArticleWithActions_(chatId, articleId, content, article.url);
}

function sendDetailedStats_(chatId) {
  var sheet = getSheet_(SHEETS.LOG);
  if (!sheet) {
    tgSend_(chatId, '❌ Không thể đọc dữ liệu.', getMainMenuKeyboard_());
    return;
  }
  
  var data = sheet.getDataRange().getValues();
  
  if (data.length <= 1) {
    tgSend_(chatId, '📭 Chưa có thống kê.', getManageMenuKeyboard_());
    return;
  }
  
  var total = data.length - 1;
  var posted = 0;
  var skipped = 0;
  var pending = 0;
  var sources = {};
  
  for (var i = 1; i < data.length; i++) {
    var status = data[i][5];
    var source = data[i][2];
    
    if (status === 'posted') posted++;
    else if (status === 'skipped') skipped++;
    else pending++;
    
    if (!sources[source]) sources[source] = 0;
    sources[source]++;
  }
  
  var message = '📈 *THỐNG KÊ CHI TIẾT*\n\n';
  message += '*Tổng quan:*\n';
  message += '• Tổng số bài: ' + total + '\n';
  message += '• ✅ Đã đăng: ' + posted + ' (' + Math.round(posted/total*100) + '%)\n';
  message += '• ❌ Đã bỏ qua: ' + skipped + ' (' + Math.round(skipped/total*100) + '%)\n';
  message += '• ⏳ Chờ xử lý: ' + pending + ' (' + Math.round(pending/total*100) + '%)\n\n';
  
  message += '*Theo nguồn:*\n';
  for (var source in sources) {
    message += '• ' + source + ': ' + sources[source] + ' bài\n';
  }
  
  tgSend_(chatId, message, getManageMenuKeyboard_());
}

// ==================== SETTINGS FUNCTIONS ====================

function sendTopicsInfo_(chatId) {
  var topics = getTopics_();
  
  var message = '🏷️ *DANH SÁCH CHỦ ĐỀ*\n\n';
  
  for (var key in topics) {
    message += '• ' + topics[key].name + '\n';
    message += '  Từ khóa: ' + topics[key].keywords.join(', ') + '\n\n';
  }
  
  tgSend_(chatId, message, getTopicsManageMenuKeyboard_());
}

function sendSourcesInfo_(chatId) {
  var sources = getSources_();
  
  var message = '📰 *DANH SÁCH NGUỒN TIN*\n\n';
  
  for (var key in sources) {
    message += '• ' + sources[key].name + '\n';
    message += '  URL: ' + sources[key].url + '\n';
    message += '  Priority: ' + (sources[key].priority || 5) + '\n\n';
  }
  
  tgSend_(chatId, message, getSourcesManageMenuKeyboard_());
}

function sendGeminiConfigMenu_(chatId) {
  var props = PropertiesService.getScriptProperties();
  var keysString = props.getProperty('GEMINI_API_KEYS') || '';
  var keys = keysString.split(',').filter(function(k) { return k.trim(); });
  var currentIndex = parseInt(props.getProperty('GEMINI_KEY_INDEX') || '0');
  
  var message = '🤖 *CẤU HÌNH GEMINI*\n\n';
  message += '• Model: ' + CONFIG.GEMINI_MODEL + '\n';
  message += '• Tổng số API keys: ' + keys.length + '\n';
  message += '• Key đang dùng: #' + (currentIndex + 1) + '\n\n';
  message += 'Chọn chức năng:';
  
  tgSend_(chatId, message, getGeminiConfigMenuKeyboard_());
}

function sendGeminiKeysList_(chatId) {
  var props = PropertiesService.getScriptProperties();
  var keysString = props.getProperty('GEMINI_API_KEYS') || '';
  var keys = keysString.split(',').map(function(k) { return k.trim(); }).filter(function(k) { return k; });
  var currentIndex = parseInt(props.getProperty('GEMINI_KEY_INDEX') || '0');
  
  if (keys.length === 0) {
    tgSend_(chatId, '❌ *CHƯA CÓ API KEY*\n\nDùng nút ➕ Thêm API key để thêm key mới.', getGeminiConfigMenuKeyboard_());
    return;
  }
  
  var message = '📋 *DANH SÁCH API KEYS* (' + keys.length + ' keys)\n\n';
  
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var prefix = key.substring(0, 15) + '...' + key.substring(key.length - 5);
    var status = (i === currentIndex) ? ' ✅ ĐANG DÙNG' : '';
    message += (i + 1) + '. `' + prefix + '`' + status + '\n';
  }
  
  message += '\n💡 Key đang dùng sẽ tự động chuyển sang key khác nếu lỗi/quota hết.';
  
  tgSend_(chatId, message, getGeminiConfigMenuKeyboard_());
}

function addGeminiKeys_(input) {
  try {
    var props = PropertiesService.getScriptProperties();
    var existingKeysString = props.getProperty('GEMINI_API_KEYS') || '';
    var existingKeys = existingKeysString.split(',').map(function(k) { return k.trim(); }).filter(function(k) { return k; });
    
    // Parse input - có thể là 1 key hoặc nhiều key (mỗi key 1 dòng)
    var newKeys = input.split('\n').map(function(k) { return k.trim(); }).filter(function(k) { return k && k.startsWith('AIza'); });
    
    if (newKeys.length === 0) {
      return { success: false, error: 'Không tìm thấy key hợp lệ. Key phải bắt đầu bằng "AIza"' };
    }
    
    // Thêm key mới vào danh sách
    var allKeys = existingKeys.concat(newKeys);
    
    // Lưu lại
    props.setProperty('GEMINI_API_KEYS', allKeys.join(','));
    
    Logger.log('[GEMINI] Added ' + newKeys.length + ' keys. Total: ' + allKeys.length);
    
    return {
      success: true,
      added: newKeys.length,
      total: allKeys.length
    };
    
  } catch (error) {
    Logger.log('[ERROR] addGeminiKeys_: ' + error.message);
    return { success: false, error: error.message };
  }
}

function deleteGeminiKey_(input) {
  try {
    var index = parseInt(input) - 1; // Chuyển từ số thứ tự (1-based) sang index (0-based)
    
    if (isNaN(index) || index < 0) {
      return { success: false, error: 'Số thứ tự không hợp lệ' };
    }
    
    var props = PropertiesService.getScriptProperties();
    var keysString = props.getProperty('GEMINI_API_KEYS') || '';
    var keys = keysString.split(',').map(function(k) { return k.trim(); }).filter(function(k) { return k; });
    
    if (index >= keys.length) {
      return { success: false, error: 'Số thứ tự vượt quá số lượng key hiện có (' + keys.length + ')' };
    }
    
    var deletedKey = keys[index];
    keys.splice(index, 1); // Xóa key tại vị trí index
    
    // Cập nhật lại
    props.setProperty('GEMINI_API_KEYS', keys.join(','));
    
    // Reset index nếu cần
    var currentIndex = parseInt(props.getProperty('GEMINI_KEY_INDEX') || '0');
    if (currentIndex >= keys.length && keys.length > 0) {
      props.setProperty('GEMINI_KEY_INDEX', '0');
    }
    
    Logger.log('[GEMINI] Deleted key #' + (index + 1) + '. Remaining: ' + keys.length);
    
    return {
      success: true,
      deletedIndex: index + 1,
      deletedKey: deletedKey,
      remaining: keys.length
    };
    
  } catch (error) {
    Logger.log('[ERROR] deleteGeminiKey_: ' + error.message);
    return { success: false, error: error.message };
  }
}

function testEachGeminiKey_(chatId) {
  tgSend_(chatId, '🧪 Đang test từng API key...', null);
  
  var props = PropertiesService.getScriptProperties();
  var keysString = props.getProperty('GEMINI_API_KEYS') || '';
  var keys = keysString.split(',').map(function(k) { return k.trim(); }).filter(function(k) { return k; });
  
  if (keys.length === 0) {
    tgSend_(chatId, '❌ Chưa có API key nào!', getGeminiConfigMenuKeyboard_());
    return;
  }
  
  var results = [];
  var testPrompt = 'Viết "OK" và trả lời bằng tiếng Việt';
  
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var keyPrefix = key.substring(0, 10) + '...';
    
    try {
      var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + CONFIG.GEMINI_MODEL + ':generateContent?key=' + key;
      
      var payload = {
        contents: [{ parts: [{ text: testPrompt }] }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 10 }
      };
      
      var options = {
        method: 'POST',
        contentType: 'application/json',
        payload: JSON.stringify(payload),
        muteHttpExceptions: true
      };
      
      var response = UrlFetchApp.fetch(url, options);
      var responseCode = response.getResponseCode();
      
      if (responseCode === 200) {
        results.push('✅ Key #' + (i + 1) + ': ' + keyPrefix + ' - OK');
      } else if (responseCode === 429) {
        results.push('⚠️ Key #' + (i + 1) + ': ' + keyPrefix + ' - Hết quota (429)');
      } else if (responseCode === 401 || responseCode === 403) {
        results.push('❌ Key #' + (i + 1) + ': ' + keyPrefix + + ' - Key không hợp lệ (' + responseCode + ')');
      } else {
        results.push('❌ Key #' + (i + 1) + ': ' + keyPrefix + ' - Lỗi ' + responseCode);
      }
      
    } catch (error) {
      results.push('❌ Key #' + (i + 1) + ': ' + keyPrefix + ' - ' + error.message);
    }
    
    // Delay nhỏ giữa các request
    Utilities.sleep(200);
  }
  
  var message = '🧪 *KẾT QUẢ TEST*\n\n';
  message += results.join('\n') + '\n\n';
  
  var okCount = results.filter(function(r) { return r.indexOf('✅') !== -1; }).length;
  var quotaCount = results.filter(function(r) { return r.indexOf('⚠️') !== -1; }).length;
  var errorCount = results.filter(function(r) { return r.indexOf('❌') !== -1; }).length;
  
  message += '*Tổng kết:*\n';
  message += '✅ Hoạt động: ' + okCount + '\n';
  message += '⚠️ Hết quota: ' + quotaCount + '\n';
  message += '❌ Lỗi: ' + errorCount;
  
  tgSend_(chatId, message, getGeminiConfigMenuKeyboard_());
}

function rotateGeminiKey_(chatId) {
  var props = PropertiesService.getScriptProperties();
  var keysString = props.getProperty('GEMINI_API_KEYS') || '';
  var keys = keysString.split(',').map(function(k) { return k.trim(); }).filter(function(k) { return k; });
  
  if (keys.length === 0) {
    tgSend_(chatId, '❌ Chưa có API key nào!', getGeminiConfigMenuKeyboard_());
    return;
  }
  
  if (keys.length === 1) {
    tgSend_(chatId, '⚠️ Chỉ có 1 key, không thể chuyển. Thêm key khác để dùng tính năng này.', getGeminiConfigMenuKeyboard_());
    return;
  }
  
  var currentIndex = parseInt(props.getProperty('GEMINI_KEY_INDEX') || '0');
  var newIndex = (currentIndex + 1) % keys.length;
  
  props.setProperty('GEMINI_KEY_INDEX', newIndex.toString());
  
  var keyPrefix = keys[newIndex].substring(0, 10) + '...';
  
  tgSend_(chatId, '🔄 Đã chuyển sang key #' + (newIndex + 1) + '\nKey: ' + keyPrefix, getGeminiConfigMenuKeyboard_());
}

function sendImageConfig_(chatId) {
  var message = '🖼️ *CẤU HÌNH ẢNH*\n\n';
  message += '• Tự động tạo prompt: Có\n';
  message += '• Lưu prompt vào Sheet: Có\n';
  message += '• Hỗ trợ: Midjourney, DALL-E, Leonardo AI\n\n';
  message += 'Nút 🖼️ PROMPT ẢNH sẽ xuất hiện với mỗi bài viết.';
  
  tgSend_(chatId, message, getSettingsMenuKeyboard_());
}

// ==================== TOOLS FUNCTIONS ====================

function testGeminiAndNotify_(chatId) {
  tgSend_(chatId, '🧪 Đang test Gemini API...', null);
  
  var prompt = 'Viết 1 câu chào tiếng Việt';
  var result = callGemini_(prompt);
  
  if (result) {
    tgSend_(chatId, '✅ *GEMINI HOẠT ĐỘNG*\n\nKết quả test:\n' + result, getToolsMenuKeyboard_());
  } else {
    tgSend_(chatId, '❌ *GEMINI LỖI*\n\nKhông thể kết nối. Kiểm tra API key.', getToolsMenuKeyboard_());
  }
}

function sendTestRSSMenu_(chatId) {
  var sources = getSources_();
  var message = '🧪 *TEST RSS*\n\n';
  message += 'Chọn nguồn để test:\n\n';
  
  for (var key in sources) {
    message += '• ' + sources[key].name + '\n';
  }
  
  message += '\n_Để test tất cả, dùng chức năng "Lấy bài mới"._';
  
  tgSend_(chatId, message, getToolsMenuKeyboard_());
}

function testTelegramAndNotify_(chatId) {
  tgSend_(chatId, '✅ *TELEGRAM HOẠT ĐỘNG*\n\nBot đã gửi tin nhắn thành công!', getToolsMenuKeyboard_());
}

function testAllAndNotify_(chatId) {
  tgSend_(chatId, '🧪 Đang chạy test toàn bộ...', null);
  
  var results = [];
  
  // Test Gemini
  var geminiResult = callGemini_('Test');
  results.push(geminiResult ? '✅ Gemini' : '❌ Gemini');
  
  // Test Sheets
  var sheet = getSheet_(SHEETS.LOG);
  results.push(sheet ? '✅ Google Sheets' : '❌ Google Sheets');
  
  // Test Telegram
  results.push('✅ Telegram (đã gửi tin nhắn)');
  
  var message = '🧪 *KẾT QUẢ TEST*\n\n';
  message += results.join('\n') + '\n\n';
  
  var topics = getTopics_();
  var sources = getSources_();
  message += '📊 Topics: ' + Object.keys(topics).length + '\n';
  message += '📊 Sources: ' + Object.keys(sources).length;
  
  tgSend_(chatId, message, getToolsMenuKeyboard_());
}

function sendErrorLog_(chatId) {
  var sheet = getSheet_(SHEETS.ERROR_LOG);
  if (!sheet) {
    tgSend_(chatId, '❌ Không thể đọc log.', getToolsMenuKeyboard_());
    return;
  }
  
  var data = sheet.getDataRange().getValues();
  
  if (data.length <= 1) {
    tgSend_(chatId, '📭 Chưa có lỗi nào.', getToolsMenuKeyboard_());
    return;
  }
  
  var message = '📋 *LOG LỖI* (' + (data.length - 1) + ' lỗi)\n\n';
  
  for (var i = data.length - 1; i >= Math.max(1, data.length - 5); i--) {
    message += '📅 ' + data[i][0] + '\n';
    message += '🔧 ' + data[i][1] + '\n';
    message += '❌ ' + data[i][2].substring(0, 100) + '\n\n';
  }
  
  tgSend_(chatId, message, getToolsMenuKeyboard_());
}

// ==================== SETUP FUNCTIONS ====================

function setupWebhook() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('TELEGRAM_BOT_TOKEN');
  var webAppUrl = props.getProperty('WEBAPP_URL');
  
  if (!token || !webAppUrl) {
    Logger.log('❌ Thiếu TELEGRAM_BOT_TOKEN hoặc WEBAPP_URL');
    Logger.log('💡 Cần cấu hình trong Project Settings > Script Properties');
    return;
  }
  
  Logger.log('🔧 Setting up webhook...');
  Logger.log('📋 URL: ' + webAppUrl);
  
  var url = 'https://api.telegram.org/bot' + token + '/setWebhook';
  
  var payload = { 
    url: webAppUrl,
    max_connections: 1  // Giảm xuống 1 để tránh spam
  };
  
  var options = {
    method: 'POST',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };
  
  var response = UrlFetchApp.fetch(url, options);
  var result = JSON.parse(response.getContentText());
  
  if (result.ok) {
    Logger.log('✅ Webhook đã được setup thành công!');
    Logger.log('📋 Webhook URL: ' + webAppUrl);
    
    // Ghi log thành công
    try {
      var sheet = getSheet_(SHEETS.ERROR_LOG);
      if (sheet) {
        sheet.appendRow([
          new Date(),
          'setupWebhook',
          'Success',
          '',
          '[Function] setupWebhook\n[ErrorType] Success\n[Message] Webhook setup thành công\n[Stack] N/A\n[ExtraData] URL: ' + webAppUrl
        ]);
      }
    } catch (e) {}
    
  } else {
    Logger.log('❌ Lỗi: ' + result.description);
    
    // Ghi lỗi
    try {
      var sheet = getSheet_(SHEETS.ERROR_LOG);
      if (sheet) {
        sheet.appendRow([
          new Date(),
          'setupWebhook',
          result.description,
          '',
          '[Function] setupWebhook\n[ErrorType] TelegramAPIError\n[Message] ' + result.description + '\n[Stack] N/A\n[ExtraData] URL: ' + webAppUrl
        ]);
      }
    } catch (e) {}
  }
  
  return result;
}

/**
 * Setup webhook với URL cụ thể (dùng khi biết URL nhưng chưa lưu vào Properties)
 */
function setupWebhookWithUrl(specificUrl) {
  if (!specificUrl) {
    Logger.log('❌ Cần cung cấp URL. Ví dụ: setupWebhookWithUrl("https://script.google.com/...")');
    return;
  }
  
  // Lưu URL vào Properties
  var props = PropertiesService.getScriptProperties();
  props.setProperty('WEBAPP_URL', specificUrl);
  Logger.log('✅ Đã lưu WEBAPP_URL: ' + specificUrl);
  
  // Setup webhook
  return setupWebhook();
}

function deleteWebhook() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('TELEGRAM_BOT_TOKEN');
  
  if (!token) {
    Logger.log('❌ Thiếu TELEGRAM_BOT_TOKEN');
    return;
  }
  
  var url = 'https://api.telegram.org/bot' + token + '/deleteWebhook';
  
  var options = {
    method: 'POST',
    muteHttpExceptions: true
  };
  
  var response = UrlFetchApp.fetch(url, options);
  var result = JSON.parse(response.getContentText());
  
  if (result.ok) {
    Logger.log('✅ Webhook đã được xóa!');
  } else {
    Logger.log('❌ Lỗi: ' + result.description);
  }
}

function getWebhookInfo() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('TELEGRAM_BOT_TOKEN');
  
  if (!token) {
    Logger.log('❌ Thiếu TELEGRAM_BOT_TOKEN');
    return;
  }
  
  var url = 'https://api.telegram.org/bot' + token + '/getWebhookInfo';
  
  var options = {
    method: 'GET',
    muteHttpExceptions: true
  };
  
  var response = UrlFetchApp.fetch(url, options);
  var result = JSON.parse(response.getContentText());
  
  // Log vào sheet
  try {
    var sheet = getSheet_('WebhookInfo');
    if (sheet) {
      sheet.appendRow([
        new Date(),
        result.ok ? 'OK' : 'ERROR',
        result.result ? result.result.url : 'N/A',
        result.result ? result.result.has_custom_certificate : 'N/A',
        result.result ? result.result.pending_update_count : 'N/A',
        result.result ? result.result.last_error_date : 'N/A',
        result.result ? result.result.last_error_message : 'N/A',
        result.result ? result.result.max_connections : 'N/A',
        result.result ? result.result.ip_address : 'N/A',
        JSON.stringify(result).substring(0, 500)
      ]);
    }
  } catch (e) {
    Logger.log('[WEBHOOK INFO] Failed to log to sheet: ' + e.message);
  }
  
  Logger.log(JSON.stringify(result, null, 2));
  return result;
}

function checkAndFixWebhook() {
  Logger.log('🔍 Checking webhook status...');
  
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('TELEGRAM_BOT_TOKEN');
  var webAppUrl = props.getProperty('WEBAPP_URL');
  
  if (!token) {
    Logger.log('❌ Thiếu TELEGRAM_BOT_TOKEN trong Script Properties');
    // Ghi lỗi vào ErrorLog
    try {
      var sheet = getSheet_(SHEETS.ERROR_LOG);
      if (sheet) {
        sheet.appendRow([
          new Date(),
          'checkAndFixWebhook',
          'Thiếu TELEGRAM_BOT_TOKEN',
          '',
          '[Function] checkAndFixWebhook\n[ErrorType] ConfigError\n[Message] TELEGRAM_BOT_TOKEN chưa được cấu hình\n[Stack] N/A\n[ExtraData] Vào Project Settings > Script Properties để thêm TELEGRAM_BOT_TOKEN'
        ]);
      }
    } catch (e) {}
    return;
  }
  
  if (!webAppUrl) {
    Logger.log('❌ Thiếu WEBAPP_URL trong Script Properties');
    Logger.log('💡 Hướng dẫn: Triển khai (Deploy) Web App và copy URL vào WEBAPP_URL');
    // Ghi lỗi vào ErrorLog
    try {
      var sheet = getSheet_(SHEETS.ERROR_LOG);
      if (sheet) {
        sheet.appendRow([
          new Date(),
          'checkAndFixWebhook',
          'Thiếu WEBAPP_URL',
          '',
          '[Function] checkAndFixWebhook\n[ErrorType] ConfigError\n[Message] WEBAPP_URL chưa được cấu hình\n[Stack] N/A\n[ExtraData] Vui lòng triển khai Web App và cập nhật WEBAPP_URL property.'
        ]);
      }
    } catch (e) {}
    return;
  }
  
  Logger.log('✅ Found TELEGRAM_BOT_TOKEN: ' + token.substring(0, 10) + '...');
  Logger.log('✅ Found WEBAPP_URL: ' + webAppUrl);
  
  var info = getWebhookInfo();
  
  if (!info || !info.ok) {
    Logger.log('❌ Failed to get webhook info');
    return;
  }
  
  var result = info.result;
  
  // Kiểm tra nếu có lỗi
  if (result.last_error_message) {
    Logger.log('⚠️ Webhook has error: ' + result.last_error_message);
    
    // Log lỗi
    logError_('WebhookCheck', { message: result.last_error_message }, { 
      error_date: result.last_error_date,
      pending_updates: result.pending_update_count 
    });
  }
  
  // Kiểm tra pending updates
  if (result.pending_update_count > 10) {
    Logger.log('⚠️ Too many pending updates: ' + result.pending_update_count);
    Logger.log('🔄 Deleting and re-setting up webhook...');
    
    // Xóa webhook và setup lại
    deleteWebhook();
    Utilities.sleep(2000);
    setupWebhook();
    
    Logger.log('✅ Webhook reset complete');
  } else {
    Logger.log('✅ Webhook looks OK. Pending updates: ' + result.pending_update_count);
    Logger.log('📋 Current webhook URL: ' + (result.url || 'Not set'));
  }
  
  return info;
}

/**
 * Convenience helper that performs a full one‑click setup:
 *   1. Deletes any existing webhook
 *   2. Sets a new webhook (using WEBAPP_URL property)
 *   3. Retrieves webhook info and logs it
 *   4. Creates a periodic health‑check trigger (every 5 minutes)
 *
 * Call this once after you deploy the script as Web App and store the URL
 * in the Script Properties (key `WEBAPP_URL`).
 */
function setupBot() {
  Logger.log("🔧 Running full bot setup...");

  // 1. remove previous webhook if present
  deleteWebhook();
  Logger.log("✅ Existing webhook removed (if any)");
  Utilities.sleep(1500);

  // 2. set new webhook
  setupWebhook();
  Logger.log("✅ New webhook requested");
  Utilities.sleep(1500);

  // 3. fetch info to ensure it's active
  getWebhookInfo();
  Logger.log("✅ Webhook info retrieved (check Sheet or logs for details)");

  // 4. install health‑check trigger so the bot can auto‑repair
  setupWebhookCheckTrigger();
  Logger.log("✅ Webhook health‑check trigger created (every 5 minutes)");

  Logger.log("🎉 setupBot finished - test by sending /start to your bot");
}

// ==================== WEBHOOK ONLY MODE ====================
// Bot chỉ dùng webhook

// (polling support removed – this bot now operates solely via webhook)

// (all polling-related code has been deleted)





// ==================== TEST FUNCTIONS ====================

function testMenu() {
  var chatId = PropertiesService.getScriptProperties().getProperty('TELEGRAM_CHAT_ID');
  if (!chatId) {
    Logger.log('❌ Thiếu TELEGRAM_CHAT_ID');
    return;
  }
  
  sendMainMenu_(chatId);
  Logger.log('✅ Menu test sent');
}

function testFetch() {
  var chatId = PropertiesService.getScriptProperties().getProperty('TELEGRAM_CHAT_ID');
  if (!chatId) {
    Logger.log('❌ Thiếu TELEGRAM_CHAT_ID');
    return;
  }
  
  fetchAndSendArticles_(chatId, 1, 'all', 'all', userId);
}

function testGemini() {
  var prompt = 'Viết 1 câu chào tiếng Việt';
  var result = callGemini_(prompt);
  
  if (result) {
    Logger.log('✅ Gemini: ' + result);
  } else {
    Logger.log('❌ Gemini lỗi');
  }
}

function testRSS() {
  var articles = fetchRSSArticles_(2, 'all', 'all');
  Logger.log('Tìm thấy ' + articles.length + ' bài');
  
  for (var i = 0; i < articles.length; i++) {
    Logger.log((i + 1) + '. ' + articles[i].title + ' (' + articles[i].source + ')');
  }
}

function testLog() {
  var sheet = getSheet_(SHEETS.LOG);
  if (sheet) {
    Logger.log('✅ Sheet Log OK');
  } else {
    Logger.log('❌ Sheet Log lỗi');
  }
}

function testAll() {
  Logger.log('=== TEST ALL ===');
  testLog();
  testGemini();
  testRSS();
  Logger.log('=== DONE ===');
}

/**
 * Test ghi log lỗi vào ErrorLog sheet
 * Chạy hàm này để kiểm tra xem cột E có ghi chi tiết lỗi không
 */
function testErrorLog() {
  Logger.log('=== TEST ERROR LOG ===');
  
  try {
    // Tạo một lỗi giả định
    throw new Error('Test error - Đây là lỗi test để kiểm tra ErrorLog');
  } catch (error) {
    var errorMsg = error ? error.message : 'Unknown error';
    var errorStack = error ? (error.stack || '') : '';
    
    // Ghi chi tiết lỗi vào ErrorLog
    var fullDetails = '[Function] testErrorLog\n';
    fullDetails += '[ErrorType] ' + (error ? error.name : 'Unknown') + '\n';
    fullDetails += '[Message] ' + errorMsg + '\n';
    fullDetails += '[Stack] ' + errorStack.substring(0, 800) + '\n';
    fullDetails += '[ExtraData] test: true, timestamp: ' + new Date().toISOString();
    
    var sheet = getSheet_(SHEETS.ERROR_LOG);
    if (sheet) {
      sheet.appendRow([
        new Date(),
        'testErrorLog',
        errorMsg,
        errorStack.substring(0, 500),
        fullDetails.substring(0, 1000)
      ]);
      Logger.log('✅ Đã ghi lỗi test vào ErrorLog sheet');
      Logger.log('📋 Chi tiết đầy đủ (cột E): ' + fullDetails.substring(0, 200) + '...');
    } else {
      Logger.log('❌ Không thể mở ErrorLog sheet');
    }
  }
  
  Logger.log('=== TEST ERROR LOG DONE ===');
  Logger.log('💡 Kiểm tra sheet ErrorLog để xem cột E có đầy đủ thông tin không');
}

/**
 * Kiểm tra cấu hình bot và ghi log trực tiếp
 * Chạy hàm này để test xem ErrorLog có hoạt động không
 */
function testConfigAndLog() {
  Logger.log('=== TEST CONFIG AND LOG ===');
  
  var logs = [];
  
  // Kiểm tra các cấu hình
  logs.push('TELEGRAM_TOKEN: ' + (CONFIG.TELEGRAM_TOKEN ? '✅ Có (' + CONFIG.TELEGRAM_TOKEN.substring(0, 10) + '...)' : '❌ Thiếu'));
  logs.push('SHEET_ID: ' + (CONFIG.SHEET_ID ? '✅ Có' : '❌ Thiếu'));
  logs.push('GEMINI_API_KEY: ' + (PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY') ? '✅ Có' : '❌ Thiếu'));
  
  // Thử ghi vào ErrorLog
  try {
    var sheet = getSheet_(SHEETS.ERROR_LOG);
    if (sheet) {
      var testData = [
        new Date(),
        'testConfigAndLog',
        'Test log entry',
        'Stack trace test',
        '[Function] testConfigAndLog\n[ErrorType] Test\n[Message] Test log entry\n[Stack] Stack trace test\n[ExtraData] ' + logs.join(', ')
      ];
      sheet.appendRow(testData);
      logs.push('✅ Ghi ErrorLog thành công');
    } else {
      logs.push('❌ Không mở được ErrorLog sheet');
    }
  } catch (e) {
    logs.push('❌ Lỗi ghi ErrorLog: ' + e.message);
  }
  
  // Log ra console
  logs.forEach(function(log) {
    Logger.log(log);
  });
  
  Logger.log('=== TEST CONFIG AND LOG DONE ===');
  
  return logs.join('\n');
}

// ==================== TRIGGER MANAGEMENT ====================

function setupWebhookCheckTrigger() {
  // Xóa tất cả trigger cũ trước
  deleteAllTriggers();
  
  // Tạo trigger mới chạy mỗi 5 phút
  ScriptApp.newTrigger('checkAndFixWebhook')
    .timeBased()
    .everyMinutes(5)
    .create();
  
  Logger.log('✅ Webhook check trigger created (every 5 minutes)');
}

function deleteAllTriggers() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    ScriptApp.deleteTrigger(triggers[i]);
  }
  Logger.log('🗑️ Deleted ' + triggers.length + ' triggers');
}

function listAllTriggers() {
  var triggers = ScriptApp.getProjectTriggers();
  Logger.log('📋 Active triggers: ' + triggers.length);
  for (var i = 0; i < triggers.length; i++) {
    var trigger = triggers[i];
    Logger.log((i+1) + '. ' + trigger.getHandlerFunction() + ' - ' + trigger.getTriggerSource());
  }
}

// ==================== MISSING FUNCTIONS ====================

/**
 * Đếm số bài viết đã lấy hôm nay
 */
function getTodayArticleCount(chatId) {
  try {
    var sheet = getSheet_(SHEETS.LOG);
    if (!sheet) return 0;
    
    var data = sheet.getDataRange().getValues();
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    var count = 0;
    
    for (var i = 1; i < data.length; i++) {
      var rowDate = new Date(data[i][0]);
      rowDate.setHours(0, 0, 0, 0);
      
      if (rowDate.getTime() === today.getTime()) {
        count++;
      }
    }
    
    return count;
  } catch (error) {
    Logger.log('[ERROR] getTodayArticleCount: ' + error.message);
    return 0;
  }
}

/**
 * Gửi danh sách bài viết hôm nay
 */
function sendTodayArticles_(chatId) {
  try {
    var sheet = getSheet_(SHEETS.LOG);
    if (!sheet) {
      tgSend_(chatId, '❌ Không thể đọc dữ liệu.', getMainMenuKeyboard_());
      return;
    }
    
    var data = sheet.getDataRange().getValues();
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    var todayArticles = [];
    
    for (var i = 1; i < data.length; i++) {
      var rowDate = new Date(data[i][0]);
      rowDate.setHours(0, 0, 0, 0);
      
      if (rowDate.getTime() === today.getTime()) {
        todayArticles.push(data[i]);
      }
    }
    
    if (todayArticles.length === 0) {
      tgSend_(chatId, '📅 *HÔM NAY*\n\nChưa có bài viết nào.', getManageMenuKeyboard_());
      return;
    }
    
    var message = '📅 *BÀI VIẾT HÔM NAY* (' + todayArticles.length + ' bài)\n\n';
    
    for (var i = 0; i < Math.min(todayArticles.length, 10); i++) {
      var status = todayArticles[i][5];
      var statusEmoji = status === 'posted' ? '✅' : (status === 'skipped' ? '❌' : '⏳');
      message += statusEmoji + ' #' + todayArticles[i][1] + ': ' + todayArticles[i][3].substring(0, 30) + '...\n';
      message += '   Nguồn: ' + todayArticles[i][2] + '\n\n';
    }
    
    if (todayArticles.length > 10) {
      message += '_... và ' + (todayArticles.length - 10) + ' bài khác_';
    }
    
    tgSend_(chatId, message, getManageMenuKeyboard_());
  } catch (error) {
    Logger.log('[ERROR] sendTodayArticles_: ' + error.message);
    tgSend_(chatId, '❌ Lỗi khi lấy bài hôm nay.', getManageMenuKeyboard_());
  }
}

/**
 * Xóa lịch sử bài viết (giữ lại 7 ngày gần nhất)
 */
function clearArticleHistory_(chatId) {
  try {
    var sheet = getSheet_(SHEETS.LOG);
    if (!sheet) {
      tgSend_(chatId, '❌ Không thể đọc dữ liệu.', getMainMenuKeyboard_());
      return;
    }
    
    var data = sheet.getDataRange().getValues();
    var cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - 7); // Giữ lại 7 ngày
    cutoffDate.setHours(0, 0, 0, 0);
    
    var deletedCount = 0;
    
    // Xóa từ dưới lên để tránh lỗi index
    for (var i = data.length - 1; i >= 1; i--) {
      var rowDate = new Date(data[i][0]);
      if (rowDate < cutoffDate) {
        sheet.deleteRow(i + 1);
        deletedCount++;
      }
    }
    
    tgSend_(chatId, '🗑️ *ĐÃ XÓA LỊCH SỬ*\n\nĐã xóa ' + deletedCount + ' bài viết cũ (trước ' + formatDate_(cutoffDate) + ').\nGiữ lại bài trong 7 ngày gần nhất.', getManageMenuKeyboard_());
  } catch (error) {
    Logger.log('[ERROR] clearArticleHistory_: ' + error.message);
    tgSend_(chatId, '❌ Lỗi khi xóa lịch sử.', getManageMenuKeyboard_());
  }
}

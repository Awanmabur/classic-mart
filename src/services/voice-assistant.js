import { z } from 'zod';
import crypto from 'node:crypto';
import { AppError } from '../core/errors.js';
import { searchStorefront } from './storefront.js';
import { generateJson, configuredModel, providerConfigured, detectPromptInjection, transcribeAudio } from './ai-provider.js';
import { assertAiQuota, recordAiUsage } from './ai.js';
import { runShopAgent } from './shop-agent.js';
import { normalizeText, parseBudget, translateQuery } from './query-words.js';

export { normalizeText, parseBudget, translateQuery };

// Classic Assistant: the voice concierge that greets visitors and does what
// they ask. Short commands ("open my cart", "the second one") are understood
// here without a model, in several languages, so they are instant. Everything
// else is a conversation with the configured model (shop-agent.js), which looks
// things up with tools and may only choose the fixed intents below. Without an
// AI provider the commands here still work. Every link is decided by this file.

export const ASSISTANT_LANGUAGES = Object.freeze({
  en: { name: 'English', speech: 'en-US' },
  sw: { name: 'Kiswahili', speech: 'sw-KE' },
  lg: { name: 'Luganda', speech: 'lg-UG' },
  rw: { name: 'Ikinyarwanda', speech: 'rw-RW' },
  fr: { name: 'Français', speech: 'fr-FR' },
  ar: { name: 'العربية', speech: 'ar-SA' },
});
const HANDWRITTEN = new Set(['en', 'sw', 'fr', 'ar']);

export const INTENTS = Object.freeze([
  'greet', 'help', 'search', 'cheaper', 'more', 'open_result', 'add_to_cart', 'buy_now', 'open_cart', 'checkout',
  'track_order', 'orders', 'sell', 'list_product', 'wishlist', 'compare', 'support', 'home', 'back', 'read_page',
  'fill_form', 'set_language', 'yes', 'no', 'stop', 'scroll_down', 'scroll_up', 'share_cart', 'price_alert',
  'stock_alert', 'bigger_text', 'high_contrast', 'data_saver', 'normal_view', 'seller_summary', 'seller_tips', 'invite_friend', 'buy_again', 'answer', 'remove_from_cart', 'set_quantity', 'clear_cart', 'unknown',
]);

// Phrases the browser speaks or shows. {name}-style slots are filled in by the
// caller. Keys are shared with public/voice-concierge.js.
const PHRASES = {
  en: {
    welcome: 'Hello and welcome to Classic Mart! I am Classic, your shopping assistant. Tell me what you need, in any language, and I will find it, add it to your cart and help you pay. No account needed.',
    welcome_back: 'Welcome back! What can I find for you today?',
    help: 'You can say things like: find a phone under 500,000. Open the first one. Add it to my cart. Buy it now. Go to checkout. Track my order. Or: I want to sell on Classic Mart.',
    found: 'I found {count} matches for {query}. {top}. Say "open the first one", "add the second one to my cart", or "show cheaper ones".',
    found_none: 'I could not find {query} in stock right now. Try another name, brand or category.',
    cheaper: 'Here are cheaper options.',
    more: 'Here are more results.',
    opening: 'Opening {name}.',
    added: 'Done! {name} is in your cart. Say "checkout" when you are ready, or keep shopping.',
    added_generic: 'Added to your cart. Say "checkout" when you are ready.',
    buying: 'Great choice. Taking you to checkout for {name}.',
    share_cart: "Opening your cart. Add your name and I will make a payment link you can send on WhatsApp to whoever is paying.",
    alert_price: "Done. I will tell you when the price of {name} drops.",
    alert_stock: "Done. I will tell you when {name} is back in stock.",
    alert_email: "Type the email where I should send the alert, then press Save alert.",
    ease_large: "Text is bigger now. Say \"normal text\" to change it back.",
    ease_contrast: "High contrast is on. Say \"normal view\" to turn it off.",
    ease_saver: "Data saver is on. Pages will load fewer pictures.",
    ease_normal: "Back to the normal view.",
    coach_summary: "Here is your shop today: {prepare} orders to prepare, {low} items running low, {live} products live.",
    coach_good: "Your shop looks good. Nothing urgent right now. Keep your photos clear and your stock up to date.",
    coach_tips: "Here is what I would do next:",
    seller_only: "The shop coach is for sellers. Say \"I want to sell\" and I will help you open a shop.",
    invite: "Opening your invite link. Share it on WhatsApp. When a friend joins and their first order arrives, you both get points.",
    buy_again_done: "I added {count} items from your last order to your cart.",
    buy_again_none: "You have no past orders to buy again yet. Search for something and I will help you buy it.",
    buy_again_guest: "Sign in to buy your past orders again. Your orders are saved in your account.",
    invite_guest: "Create a free account first, then you get a link to invite friends. You both earn points after their first order.",
    which_product: 'Which product? Search first, or open a product, then say "add it to my cart".',
    cart: 'Here is your cart.',
    checkout: 'Let us check out. You do not need an account.',
    track: 'Opening order tracking. Have your order number ready.',
    orders: 'Opening your orders.',
    sell: 'Wonderful! Let us set up your seller account. I will ask a few questions and fill the form for you.',
    list_product: 'Let us list a product. Tap Snap to sell and take a photo, or describe it in one sentence with the price and how many you have.',
    wishlist: 'Opening your wishlist.',
    compare: 'Opening product comparison.',
    support: 'Opening the help centre. You can also say what went wrong and I will guide you.',
    home: 'Going to the home page.',
    back: 'Going back.',
    language: 'I will speak {language} from now on.',
    stop: 'Okay, I will be here when you need me. Tap the microphone any time.',
    not_understood: 'Sorry, I did not catch that. You can say "find shoes", "go to checkout" or "help".',
    ask_name: 'What is your full name?',
    ask_phone: 'What is your phone number?',
    ask_email: 'What is your email address? You can spell it, or type it.',
    ask_address: 'Where should we deliver? Say the street, building or a nearby landmark.',
    ask_city: 'Which city or town?',
    ask_delivery: 'How would you like delivery: standard, express, or pickup?',
    ask_payment: 'How will you pay: mobile money, card, or cash on delivery?',
    ask_store: 'What is the name of your store?',
    ask_focus: 'What do you sell?',
    ask_location: 'Where is your business located?',
    ask_title: 'What is the product called?',
    ask_price: 'What is the price?',
    ask_quantity: 'How many do you have in stock?',
    ask_field: 'What should I put for {field}?',
    type_password: 'For your safety, please type your password yourself. Never say it out loud.',
    review_total: 'Your total is {total}, delivered to {city}. By saying yes you agree to the marketplace terms. Shall I place the order?',
    placing: 'Placing your order now.',
    order_placed: 'Your order is placed! The order number is on this page. We will email your receipt and tracking updates.',
    cancelled: 'Okay, I have not placed the order. You can change anything on the form.',
    form_done: 'The form is filled. Please check it and press the button to continue.',
    skipped: 'Skipped.',
    listening: 'Listening…',
    thinking: 'One moment…',
    searching: 'Looking for {query}…',
    ai_busy: 'I could not think that through just now. Please ask me again in a moment. I can still search, open your cart and take you to checkout.',
    check_answer: 'That does not look right.',
    removed: '{name} is out of your cart.',
    quantity_set: '{name}: {quantity} in your cart now.',
    cart_cleared: 'Your cart is empty now.',
    suggest_gift: 'Help me find a gift',
    suggest_phone: 'Show me phones',
    suggest_delivery: 'What does delivery cost?',
    tap_to_talk: 'Tap to talk',
    type_here: 'Or type here, in any language',
    tap_continue: 'Tap anywhere to continue with Classic',
    voice_unsupported: 'This browser cannot hear speech. Type your request instead.',
  },
  sw: {
    welcome: 'Habari na karibu Classic Mart! Mimi ni Classic, msaidizi wako wa ununuzi. Niambie unachohitaji, kwa lugha yoyote, nami nitakitafuta, nikiweke kwenye kikapu na kukusaidia kulipa. Huhitaji akaunti.',
    welcome_back: 'Karibu tena! Nikutafutie nini leo?',
    help: 'Unaweza kusema: tafuta simu chini ya 500,000. Fungua ya kwanza. Weka kwenye kikapu. Nunua sasa. Nenda kulipa. Fuatilia oda yangu. Au: nataka kuuza kwenye Classic Mart.',
    found: 'Nimepata bidhaa {count} za {query}. {top}. Sema "fungua ya kwanza", "weka ya pili kwenye kikapu", au "nionyeshe za bei nafuu".',
    found_none: 'Sijapata {query} kwa sasa. Jaribu jina, chapa au aina nyingine.',
    cheaper: 'Hizi ni za bei nafuu zaidi.',
    more: 'Hizi ni zaidi.',
    opening: 'Ninafungua {name}.',
    added: 'Tayari! {name} iko kwenye kikapu chako. Sema "lipa" ukiwa tayari, au endelea kununua.',
    added_generic: 'Imewekwa kwenye kikapu. Sema "lipa" ukiwa tayari.',
    buying: 'Chaguo zuri. Ninakupeleka kulipia {name}.',
    share_cart: "Nafungua kikapu chako. Andika jina lako nami nitatengeneza kiungo cha malipo cha kutuma kwa WhatsApp kwa atakayelipa.",
    alert_price: "Sawa. Nitakujulisha bei ya {name} ikishuka.",
    alert_stock: "Sawa. Nitakujulisha {name} ikirudi dukani.",
    alert_email: "Andika barua pepe ya kupokea taarifa, kisha bonyeza Hifadhi.",
    ease_large: "Maandishi sasa ni makubwa. Sema \"maandishi ya kawaida\" kurudisha.",
    ease_contrast: "Rangi zenye utofautishaji mkubwa zimewashwa.",
    ease_saver: "Hali ya kuokoa data imewashwa. Kurasa zitapakia picha chache.",
    ease_normal: "Tumerudi kwenye mwonekano wa kawaida.",
    coach_summary: "Hali ya duka lako leo: oda {prepare} za kuandaa, bidhaa {low} zinakaribia kuisha, bidhaa {live} ziko hewani.",
    coach_good: "Duka lako liko vizuri. Hakuna jambo la haraka sasa. Weka picha wazi na idadi ya bidhaa sahihi.",
    coach_tips: "Haya ndiyo ningefanya kwanza:",
    seller_only: "Mshauri wa duka ni kwa wauzaji. Sema \"nataka kuuza\" nami nitakusaidia kufungua duka.",
    invite: "Nafungua kiungo chako cha mwaliko. Kitume kwa WhatsApp. Rafiki akijiunga na oda yake ya kwanza ikifika, nyote mnapata pointi.",
    buy_again_done: "Nimeweka bidhaa {count} kutoka oda yako ya mwisho kwenye kikapu chako.",
    buy_again_none: "Bado huna oda za zamani za kununua tena. Tafuta kitu na nitakusaidia kukinunua.",
    buy_again_guest: "Ingia kwenye akaunti yako ili kununua tena oda zako za zamani. Oda zako zimehifadhiwa kwenye akaunti yako.",
    invite_guest: "Fungua akaunti ya bure kwanza, kisha utapata kiungo cha kualika marafiki. Nyote mnapata pointi baada ya oda yao ya kwanza.",
    which_product: 'Bidhaa gani? Tafuta kwanza au fungua bidhaa, kisha sema "weka kwenye kikapu".',
    cart: 'Hiki ndicho kikapu chako.',
    checkout: 'Twende tulipe. Huhitaji akaunti.',
    track: 'Ninafungua ufuatiliaji wa oda. Weka namba ya oda tayari.',
    orders: 'Ninafungua oda zako.',
    sell: 'Vizuri sana! Tuanzishe akaunti yako ya muuzaji. Nitakuuliza maswali machache na kujaza fomu kwa ajili yako.',
    list_product: 'Tuweke bidhaa. Gusa Snap to sell upige picha, au ielezee kwa sentensi moja pamoja na bei na idadi uliyo nayo.',
    wishlist: 'Ninafungua orodha yako ya matamanio.',
    compare: 'Ninafungua ulinganisho wa bidhaa.',
    support: 'Ninafungua kituo cha msaada.',
    home: 'Ninaenda ukurasa wa mwanzo.',
    back: 'Ninarudi nyuma.',
    language: 'Nitazungumza {language} kuanzia sasa.',
    stop: 'Sawa, nipo ukinihitaji. Gusa kipaza sauti wakati wowote.',
    not_understood: 'Samahani, sijasikia vizuri. Unaweza kusema "tafuta viatu", "nenda kulipa" au "msaada".',
    ask_name: 'Jina lako kamili ni nani?',
    ask_phone: 'Namba yako ya simu ni ipi?',
    ask_email: 'Barua pepe yako ni ipi? Unaweza kuitaja herufi moja moja au kuiandika.',
    ask_address: 'Tukuletee wapi? Taja mtaa, jengo au alama ya karibu.',
    ask_city: 'Mji gani?',
    ask_delivery: 'Unapenda usafirishaji upi: kawaida, haraka, au kuchukua mwenyewe?',
    ask_payment: 'Utalipa vipi: pesa kwa simu, kadi, au pesa wakati wa kupokea?',
    ask_store: 'Duka lako linaitwaje?',
    ask_focus: 'Unauza nini?',
    ask_location: 'Biashara yako iko wapi?',
    ask_title: 'Bidhaa inaitwaje?',
    ask_price: 'Bei ni kiasi gani?',
    ask_quantity: 'Una ngapi kwenye stoo?',
    ask_field: 'Niweke nini kwenye {field}?',
    type_password: 'Kwa usalama wako, andika nenosiri lako mwenyewe. Usilitaje kwa sauti.',
    review_total: 'Jumla ni {total}, kuletwa {city}. Ukisema ndiyo unakubali masharti ya soko. Niweke oda?',
    placing: 'Ninaweka oda yako sasa.',
    order_placed: 'Oda yako imewekwa! Namba ya oda iko kwenye ukurasa huu. Tutakutumia risiti na taarifa za ufuatiliaji kwa barua pepe.',
    cancelled: 'Sawa, sijaweka oda. Unaweza kubadilisha chochote kwenye fomu.',
    form_done: 'Fomu imejazwa. Tafadhali iangalie kisha bonyeza kitufe kuendelea.',
    skipped: 'Nimeruka.',
    listening: 'Ninasikiliza…',
    thinking: 'Subiri kidogo…',
    searching: 'Ninatafuta {query}…',
    ai_busy: 'Sijaweza kufikiria hilo kwa sasa. Tafadhali niulize tena baada ya muda mfupi. Bado naweza kutafuta, kufungua kikapu na kukupeleka kulipa.',
    check_answer: 'Hiyo haionekani kuwa sahihi.',
    removed: '{name} imeondolewa kwenye kikapu chako.',
    quantity_set: '{name}: sasa ziko {quantity} kwenye kikapu chako.',
    cart_cleared: 'Kikapu chako sasa ni tupu.',
    suggest_gift: 'Nisaidie kupata zawadi',
    suggest_phone: 'Nionyeshe simu',
    suggest_delivery: 'Usafirishaji ni bei gani?',
    tap_to_talk: 'Gusa uongee',
    type_here: 'Au andika hapa, kwa lugha yoyote',
    tap_continue: 'Gusa popote kuendelea na Classic',
    voice_unsupported: 'Kivinjari hiki hakisikii sauti. Andika ombi lako badala yake.',
  },
  fr: {
    welcome: 'Bonjour et bienvenue sur Classic Mart ! Je suis Classic, votre assistant d’achat. Dites-moi ce qu’il vous faut, dans n’importe quelle langue, je le trouve, l’ajoute au panier et vous aide à payer. Aucun compte nécessaire.',
    welcome_back: 'Bon retour ! Que puis-je trouver pour vous aujourd’hui ?',
    help: 'Vous pouvez dire : cherche un téléphone à moins de 500 000. Ouvre le premier. Ajoute-le au panier. Acheter maintenant. Aller au paiement. Suivre ma commande. Ou : je veux vendre sur Classic Mart.',
    found: 'J’ai trouvé {count} résultats pour {query}. {top}. Dites « ouvre le premier », « ajoute le deuxième au panier » ou « moins cher ».',
    found_none: 'Je ne trouve pas {query} en stock pour le moment. Essayez un autre nom, une marque ou une catégorie.',
    cheaper: 'Voici des options moins chères.',
    more: 'Voici d’autres résultats.',
    opening: 'J’ouvre {name}.',
    added: 'C’est fait ! {name} est dans votre panier. Dites « paiement » quand vous êtes prêt.',
    added_generic: 'Ajouté au panier. Dites « paiement » quand vous êtes prêt.',
    buying: 'Excellent choix. Je vous emmène au paiement pour {name}.',
    share_cart: "J'ouvre votre panier. Indiquez votre nom et je crée un lien de paiement à envoyer sur WhatsApp à la personne qui paie.",
    alert_price: "C'est fait. Je vous préviendrai quand le prix de {name} baissera.",
    alert_stock: "C'est fait. Je vous préviendrai quand {name} sera de retour en stock.",
    alert_email: "Saisissez l'e-mail qui recevra l'alerte, puis appuyez sur Enregistrer.",
    ease_large: "Le texte est plus grand. Dites « texte normal » pour revenir.",
    ease_contrast: "Le contraste élevé est activé. Dites « affichage normal » pour le couper.",
    ease_saver: "L'économiseur de données est activé. Les pages chargeront moins d'images.",
    ease_normal: "Retour à l'affichage normal.",
    coach_summary: "Votre boutique aujourd'hui : {prepare} commandes à préparer, {low} articles bientôt épuisés, {live} produits en ligne.",
    coach_good: "Votre boutique va bien. Rien d'urgent pour l'instant. Gardez des photos nettes et un stock à jour.",
    coach_tips: "Voici ce que je ferais ensuite :",
    seller_only: "Le coach de boutique est pour les vendeurs. Dites \"je veux vendre\" et je vous aide à ouvrir une boutique.",
    invite: "J'ouvre votre lien d'invitation. Partagez-le sur WhatsApp. Quand un ami s'inscrit et reçoit sa première commande, vous gagnez tous les deux des points.",
    buy_again_done: "J'ai ajouté {count} articles de votre dernière commande à votre panier.",
    buy_again_none: "Vous n'avez pas encore de commande à racheter. Cherchez un produit et je vous aide à l'acheter.",
    buy_again_guest: "Connectez-vous pour racheter vos commandes passées. Elles sont enregistrées dans votre compte.",
    invite_guest: "Créez d'abord un compte gratuit, puis vous aurez un lien pour inviter vos amis. Vous gagnez tous les deux des points après leur première commande.",
    which_product: 'Quel produit ? Cherchez d’abord ou ouvrez un produit, puis dites « ajoute au panier ».',
    cart: 'Voici votre panier.',
    checkout: 'Passons au paiement. Aucun compte nécessaire.',
    track: 'J’ouvre le suivi de commande. Préparez votre numéro de commande.',
    orders: 'J’ouvre vos commandes.',
    sell: 'Parfait ! Créons votre compte vendeur. Je vous pose quelques questions et je remplis le formulaire.',
    list_product: 'Ajoutons un produit. Touchez Snap to sell et prenez une photo, ou décrivez-le en une phrase avec le prix et la quantité.',
    wishlist: 'J’ouvre votre liste d’envies.',
    compare: 'J’ouvre la comparaison.',
    support: 'J’ouvre le centre d’aide.',
    home: 'Retour à l’accueil.',
    back: 'Je reviens en arrière.',
    language: 'Je parlerai {language} à partir de maintenant.',
    stop: 'D’accord, je reste là si besoin. Touchez le micro à tout moment.',
    not_understood: 'Désolé, je n’ai pas compris. Dites « cherche des chaussures », « paiement » ou « aide ».',
    ask_name: 'Quel est votre nom complet ?',
    ask_phone: 'Quel est votre numéro de téléphone ?',
    ask_email: 'Quelle est votre adresse e-mail ? Vous pouvez l’épeler ou l’écrire.',
    ask_address: 'Où livrer ? Dites la rue, le bâtiment ou un repère proche.',
    ask_city: 'Quelle ville ?',
    ask_delivery: 'Quelle livraison : standard, express ou retrait ?',
    ask_payment: 'Comment payer : mobile money, carte ou paiement à la livraison ?',
    ask_store: 'Quel est le nom de votre boutique ?',
    ask_focus: 'Que vendez-vous ?',
    ask_location: 'Où se trouve votre entreprise ?',
    ask_title: 'Comment s’appelle le produit ?',
    ask_price: 'Quel est le prix ?',
    ask_quantity: 'Combien en avez-vous en stock ?',
    ask_field: 'Que dois-je mettre pour {field} ?',
    type_password: 'Pour votre sécurité, tapez vous-même votre mot de passe. Ne le dites jamais à voix haute.',
    review_total: 'Le total est de {total}, livré à {city}. En disant oui, vous acceptez les conditions. Je passe la commande ?',
    placing: 'Je passe votre commande.',
    order_placed: 'Votre commande est passée ! Le numéro est sur cette page. Nous vous enverrons le reçu et le suivi par e-mail.',
    cancelled: 'D’accord, la commande n’est pas passée. Vous pouvez tout modifier.',
    form_done: 'Le formulaire est rempli. Vérifiez-le puis appuyez sur le bouton pour continuer.',
    skipped: 'Ignoré.',
    listening: 'J’écoute…',
    thinking: 'Un instant…',
    searching: 'Je cherche {query}…',
    ai_busy: 'Je n’ai pas pu réfléchir à cela pour l’instant. Redemandez-moi dans un moment. Je peux toujours chercher, ouvrir votre panier et vous mener au paiement.',
    check_answer: 'Cela ne semble pas correct.',
    removed: '{name} n’est plus dans votre panier.',
    quantity_set: '{name} : {quantity} dans votre panier.',
    cart_cleared: 'Votre panier est vide.',
    suggest_gift: 'Aide-moi à trouver un cadeau',
    suggest_phone: 'Montre-moi des téléphones',
    suggest_delivery: 'Combien coûte la livraison ?',
    tap_to_talk: 'Touchez pour parler',
    type_here: 'Ou écrivez ici, dans n’importe quelle langue',
    tap_continue: 'Touchez n’importe où pour continuer avec Classic',
    voice_unsupported: 'Ce navigateur ne reconnaît pas la voix. Écrivez votre demande.',
  },
  ar: {
    welcome: 'مرحبًا بك في كلاسيك مارت! أنا كلاسيك، مساعدك في التسوق. أخبرني بما تحتاجه بأي لغة، وسأجده وأضيفه إلى سلتك وأساعدك في الدفع. لا حاجة إلى حساب.',
    welcome_back: 'أهلًا بعودتك! ماذا أبحث لك اليوم؟',
    help: 'يمكنك أن تقول: ابحث عن هاتف بأقل من 500,000. افتح الأول. أضفه إلى السلة. اشترِ الآن. اذهب إلى الدفع. تتبع طلبي. أو: أريد أن أبيع في كلاسيك مارت.',
    found: 'وجدت {count} نتائج لـ {query}. {top}. قل «افتح الأول» أو «أضف الثاني إلى السلة» أو «أرخص».',
    found_none: 'لم أجد {query} متوفرًا الآن. جرّب اسمًا أو علامة أو فئة أخرى.',
    cheaper: 'هذه خيارات أرخص.',
    more: 'هذه نتائج أخرى.',
    opening: 'أفتح {name}.',
    added: 'تم! {name} في سلتك. قل «الدفع» عندما تكون جاهزًا.',
    added_generic: 'أضيف إلى السلة. قل «الدفع» عندما تكون جاهزًا.',
    buying: 'اختيار رائع. أنقلك إلى الدفع لـ {name}.',
    share_cart: "أفتح سلتك. اكتب اسمك وسأنشئ رابط دفع ترسله عبر واتساب إلى من سيدفع.",
    alert_price: "تم. سأخبرك عندما ينخفض سعر {name}.",
    alert_stock: "تم. سأخبرك عندما يتوفر {name} من جديد.",
    alert_email: "اكتب البريد الإلكتروني لاستلام التنبيه ثم اضغط حفظ.",
    ease_large: "أصبح النص أكبر. قل «نص عادي» للعودة.",
    ease_contrast: "تم تشغيل التباين العالي. قل «عرض عادي» لإيقافه.",
    ease_saver: "تم تشغيل توفير البيانات. ستعرض الصفحات صورًا أقل.",
    ease_normal: "عدنا إلى العرض العادي.",
    coach_summary: "متجرك اليوم: {prepare} طلبات للتجهيز، {low} منتجات قاربت على النفاد، {live} منتجات معروضة.",
    coach_good: "متجرك في حالة جيدة. لا شيء عاجل الآن. حافظ على صور واضحة ومخزون محدث.",
    coach_tips: "هذا ما أنصح بفعله بعد ذلك:",
    seller_only: "مدرب المتجر مخصص للبائعين. قل \"أريد أن أبيع\" وسأساعدك على فتح متجر.",
    invite: "أفتح رابط الدعوة الخاص بك. شاركه عبر واتساب. عندما ينضم صديق وتصل أول طلبية له، تحصلان كلاكما على نقاط.",
    buy_again_done: "أضفت {count} منتجات من طلبك الأخير إلى سلتك.",
    buy_again_none: "ليس لديك طلبات سابقة لإعادة شرائها بعد. ابحث عن شيء وسأساعدك في شرائه.",
    buy_again_guest: "سجّل الدخول لإعادة شراء طلباتك السابقة. طلباتك محفوظة في حسابك.",
    invite_guest: "أنشئ حسابا مجانيا أولا، ثم تحصل على رابط لدعوة أصدقائك. تحصلان كلاكما على نقاط بعد أول طلبية لهم.",
    which_product: 'أي منتج؟ ابحث أولًا أو افتح منتجًا، ثم قل «أضفه إلى السلة».',
    cart: 'هذه سلتك.',
    checkout: 'لننتقل إلى الدفع. لا حاجة إلى حساب.',
    track: 'أفتح تتبع الطلب. جهّز رقم الطلب.',
    orders: 'أفتح طلباتك.',
    sell: 'رائع! لننشئ حساب البائع. سأطرح بعض الأسئلة وأملأ النموذج لك.',
    list_product: 'لنضف منتجًا. المس Snap to sell والتقط صورة، أو صفه في جملة واحدة مع السعر والكمية.',
    wishlist: 'أفتح قائمة الرغبات.',
    compare: 'أفتح المقارنة.',
    support: 'أفتح مركز المساعدة.',
    home: 'أذهب إلى الصفحة الرئيسية.',
    back: 'أعود إلى الخلف.',
    language: 'سأتحدث {language} من الآن.',
    stop: 'حسنًا، أنا هنا عند الحاجة. المس الميكروفون في أي وقت.',
    not_understood: 'عذرًا، لم أفهم. قل «ابحث عن أحذية» أو «الدفع» أو «مساعدة».',
    ask_name: 'ما اسمك الكامل؟',
    ask_phone: 'ما رقم هاتفك؟',
    ask_email: 'ما بريدك الإلكتروني؟ يمكنك تهجئته أو كتابته.',
    ask_address: 'أين نوصل الطلب؟ اذكر الشارع أو المبنى أو معلمًا قريبًا.',
    ask_city: 'أي مدينة؟',
    ask_delivery: 'أي توصيل تفضل: عادي أو سريع أو استلام؟',
    ask_payment: 'كيف ستدفع: محفظة الهاتف أو البطاقة أو الدفع عند الاستلام؟',
    ask_store: 'ما اسم متجرك؟',
    ask_focus: 'ماذا تبيع؟',
    ask_location: 'أين يقع عملك؟',
    ask_title: 'ما اسم المنتج؟',
    ask_price: 'ما السعر؟',
    ask_quantity: 'كم لديك في المخزون؟',
    ask_field: 'ماذا أكتب في {field}؟',
    type_password: 'حفاظًا على أمانك، اكتب كلمة المرور بنفسك ولا تقلها بصوت عالٍ.',
    review_total: 'المجموع {total}، والتوصيل إلى {city}. بقولك نعم توافق على شروط السوق. هل أضع الطلب؟',
    placing: 'أضع طلبك الآن.',
    order_placed: 'تم وضع طلبك! رقم الطلب في هذه الصفحة. سنرسل الإيصال وتحديثات التتبع إلى بريدك.',
    cancelled: 'حسنًا، لم أضع الطلب. يمكنك تعديل أي شيء.',
    form_done: 'تم ملء النموذج. راجعه ثم اضغط الزر للمتابعة.',
    skipped: 'تم التخطي.',
    listening: 'أستمع…',
    thinking: 'لحظة…',
    searching: 'أبحث عن {query}…',
    ai_busy: 'لم أتمكن من التفكير في ذلك الآن. اسألني مرة أخرى بعد قليل. ما زلت أستطيع البحث وفتح سلتك ونقلك إلى الدفع.',
    check_answer: 'لا يبدو ذلك صحيحًا.',
    removed: 'أزلت {name} من سلتك.',
    quantity_set: '{name}: الكمية الآن {quantity} في سلتك.',
    cart_cleared: 'سلتك فارغة الآن.',
    suggest_gift: 'ساعدني في إيجاد هدية',
    suggest_phone: 'أرني الهواتف',
    suggest_delivery: 'كم تكلفة التوصيل؟',
    tap_to_talk: 'المس للتحدث',
    type_here: 'أو اكتب هنا بأي لغة',
    tap_continue: 'المس أي مكان للمتابعة مع كلاسيك',
    voice_unsupported: 'هذا المتصفح لا يتعرف على الصوت. اكتب طلبك بدلًا من ذلك.',
  },
};
export const PHRASE_KEYS = Object.freeze(Object.keys(PHRASES.en));

// Words people use for each command, per language. Matching is accent- and
// case-insensitive. Luganda and Kinyarwanda cover the most common words.
const LEXICON = [
  ['stop', /^(stop|cancel|quiet|be quiet|shut up|enough|nyamaza|acha|basi|inatosha|arr[eê]te|tais[- ]toi|stop ça|توقف|اسكت|kaakati|sirika|hagarara|ceceka)[.!]?$/],
  ['yes', /^(yes|yeah|yep|sure|ok(ay)?|correct|confirm|go ahead|place (the )?order|ndiyo|ndio|sawa|naam|oui|d'accord|vas-y|نعم|أجل|موافق|yee|ye|kale|yego|ego)[.!]?$/],
  ['no', /^(no|nope|not now|don'?t|hapana|la|siyo|non|pas maintenant|لا|nedda|si|oya)[.!]?$/],
  ['greet', /^(hi|hello|hey|good (morning|afternoon|evening)|habari|hujambo|mambo|jambo|salam|bonjour|salut|bonsoir|مرحبا|السلام عليكم|oli otya|gyebale|muraho|mwiriwe|mwaramutse)\b/],
  ['seller_summary', /\b(how is my (shop|store|business)( doing)?|my (shop|store) (report|summary|status|today)|my sales|sales today|how (are|were) my sales|shop report|seller report|duka langu (linaendeleaje|likoje|leo)|mauzo yangu|ripoti ya duka|comment va ma boutique|mes ventes|rapport de (ma )?boutique|كيف حال متجري|مبيعاتي|تقرير المتجر)\b/],
  ['seller_tips', /\b(shop coach|seller tips|(give me|any) (tips|advice)|how (can|do) i (sell more|get more (buyers|sales|orders))|sell more|what should i (restock|do next|improve)|(price|pricing) (advice|help|tips?)|is my price (good|right|ok(ay)?)|nishauri|ushauri wa (duka|biashara|bei)|niuze zaidi|conseils (de vente|pour ma boutique)|vendre plus|نصائح (للمتجر|البيع)|أبيع أكثر)\b/],
  ['invite_friend', /\b(invite|refer) (a |my )?(friends?|someone|people|family)\b|\b(referral|invite) (link|code)\b|\bmy referral\b|\balika (rafiki|marafiki)\b|\binviter (un |des |mes )?amis?\b|\bparrainage\b|ادع (صديق|أصدقائي)|رابط الدعوة/],
  ['buy_again', /\b(buy (it |this |that |them |these )?again|order (it |this |that |them |everything )?again|re-?order|repeat (my )?(last )?order|same (order )?as last time|my usual (order|shopping)|nunua tena|agiza tena|rudia oda( yangu)?|racheter|commander (a|à) nouveau|commander encore|refaire (ma|la) (derni[eè]re )?commande)\b|اشتر(ي)? (مرة أخرى|ثانية)|أعد (الطلب|طلبي)|اطلب مرة أخرى/],
  ['share_cart', /\b(ask|send|share)\b.*\b(to pay|pay for|my cart|the cart|payment link)\b|\bsomeone (else )?(to )?pay\b|\bmlipie\b|\bwalipie\b|\b(mtu|mzazi|mama|baba|kaka|dada)\b.*\blipe\b|\bpartage(r)? (mon|le) panier\b|\bfaire payer\b|شارك السلة|ليدفع/],
  ['price_alert', /\b(tell|notify|alert|let|remind) me\b.*\b(cheaper|price (drops|goes down|falls|reduces)|on sale|discount)\b|\bprice (drop )?alert\b|\bwatch (the )?price\b|\bnijulishe\b.*\bbei\b|\bpr[eé]viens[- ]moi\b.*\bprix\b|\balerte (de )?prix\b|(أخبرني|نبهني).*السعر/],
  ['stock_alert', /\b(tell|notify|alert|let|remind) me\b.*\b(back in stock|in stock|available|restock(ed)?|comes back)\b|\brestock alert\b|\bnijulishe\b.*\b(ikirudi|ikipatikana|ikifika)\b|\bpr[eé]viens[- ]moi\b.*\b(stock|disponible)\b|(أخبرني|نبهني).*(متوفر|المخزون)/],
  ['normal_view', /\b(normal|regular|smaller|small) (text|view|size|font|screen)\b|\bzoom out\b|\b(turn off|switch off|disable|stop) (the )?(high contrast|data saver|easy view|big text|bigger text)\b|\bmaandishi ya kawaida\b|\bmwonekano wa kawaida\b|\btexte normal\b|\baffichage normal\b|نص عادي|عرض عادي/],
  ['bigger_text', /\b(bigger|larger|large|big) (text|font|letters|writing|words)\b|\b(make|increase) (the )?(text|font|letters|writing) (bigger|larger)\b|\bzoom in\b|\bmaandishi makubwa\b|\bongeza (ukubwa wa )?maandishi\b|\b(texte|police|écriture) plus grand(e)?\b|\bagrandi(r|s) le texte\b|كبر الخط|خط أكبر|نص أكبر/],
  ['high_contrast', /\b(high contrast|more contrast|hard to see|can'?t see (well|clearly)|i can'?t see)\b|\butofautishaji\b|\bsioni vizuri\b|\bcontraste (élevé|eleve|fort)\b|\bje vois mal\b|تباين عال|لا أرى جيدا/],
  ['data_saver', /\b(data saver|save (my )?data|low data|slow (internet|connection|network)|my data is (finishing|low))\b|\bokoa data\b|\bmtandao (ni |wa )?(polepole|mdogo)\b|\b[eé]conom(ie|iser) (de |les )?donn[eé]es\b|\bconnexion lente\b|توفير البيانات|الإنترنت بطيء/],
  ['help', /\b(help|what can you do|how does (this|it) work|msaada|nisaidie|unaweza kufanya nini|aide|aidez|que peux[- ]tu faire|مساعدة|ساعدني|nnyamba|mfasha|ubufasha)\b/],
  ['set_language', /\b(speak|talk|use|switch to|in) (english|swahili|kiswahili|luganda|french|fran[cç]ais|arabic|kinyarwanda)\b|\b(ongea|zungumza) (kiswahili|kiingereza|kifaransa|kiarabu)\b|\bparle(z)? (anglais|swahili|fran[cç]ais|arabe)\b|تحدث (بالعربية|بالإنجليزية|بالفرنسية)/],
  ['sell', /\b(sell|seller|vendor|open (a|my) (shop|store)|start (a|my) (shop|store|business)|become a seller|kuuza|nataka kuuza|muuzaji|fungua duka|vendre|vendeur|ouvrir (une|ma) boutique|أبيع|بائع|افتح متجر|kutunda|okutunda|nnyagala okutunda|gucuruza|ndashaka gucuruza)\b/],
  ['list_product', /\b(list|add|upload|post) (a |my |new )?(product|item)s?\b|\bweka bidhaa\b|\bajouter un produit\b|أضف منتج/],
  ['buy_now', /\b(buy (it|this|that|the [a-z]+( one)?)? ?now|buy now|i('ll| will) (buy|take) (it|this)|order (it|this) now|nunua sasa|nunua hii|nataka kununua hii|ach[eè]te(r)? (maintenant|[cç]a)|je (le|la) prends|اشتر(ي|ِ)? (الآن|هذا)|gula kati|gura ubu)\b/],
  ['add_to_cart', /\b(add|put)\b.*\b(cart|basket|bag)\b|\badd (it|this|that|the [a-z]+( one)?)\b|\b(weka|ongeza)\b.*\b(kikapu|kapu)\b|\bajoute(r|z)?\b.*\bpanier\b|أضف.*السلة|\bteeka\b.*\bkkapu\b|\bshyira\b.*\bigitebo\b/],
  ['checkout', /\b(check ?out|pay( now)?|payment|proceed to pay|lipa|kulipa|nenda kulipa|malipo|payer|paiement|passer commande|ادفع|الدفع|الخروج|sasula|kwishyura|ishyura)\b/],
  ['open_cart', /\b(open|show|see|view|go to|what'?s in) (my |the )?(cart|basket|bag)\b|^(my )?(cart|basket)$|\bkikapu (changu)?\b|\bmon panier\b|\bpanier\b|السلة|سلتي|\bkkapu\b|\bigitebo\b/],
  ['track_order', /\b(track|tracking|where is my (order|parcel|package)|order status|fuatilia|oda yangu iko wapi|suivre|o[uù] est ma commande|تتبع|أين طلبي|kunoonya|gukurikirana)\b/],
  ['orders', /\b(my orders|order history|past orders|oda zangu|mes commandes|طلباتي)\b/],
  ['wishlist', /\b(wishlist|wish list|saved items|favou?rites|matamanio|liste d'envies|favoris|المفضلة|قائمة الرغبات)\b/],
  ['compare', /\b(compare|comparison|linganisha|comparer|قارن)\b/],
  ['support', /\b(support|customer (care|service)|complain|complaint|problem with|contact (you|us)|huduma kwa wateja|tatizo|service client|probl[eè]me|خدمة العملاء|مشكلة|obuyambi)\b/],
  ['fill_form', /\b(fill|complete) (in |out )?(this|the|my) form\b|\bjaza fomu\b|\bremplis le formulaire\b|املأ النموذج/],
  ['read_page', /\b(read (this|it|the page|the description|aloud|out)|what does (it|this) say|describe (it|this)|tell me about (it|this)|soma|nisomee|lis(-| )(moi|le)|lire|اقرأ|soma ibi)\b/],
  ['cheaper', /\b(cheaper|less expensive|lower price|cheapest|budget|bei (nafuu|rahisi|ya chini)|nafuu zaidi|moins cher|pas cher|أرخص|سعر أقل|ebisinga obuseere|bihendutse)\b/],
  ['more', /^(show )?(more|next|next page|more results|zaidi|nyingine|plus|suivant|encore|المزيد|التالي|ebirala|ibindi)( results| please| zaidi)?$/],
  ['home', /\b(go )?(home|home ?page|main page|nyumbani|ukurasa wa mwanzo|accueil|الرئيسية|eka|ahabanza)\b/],
  ['back', /^(go )?back$|\b(go back|previous page|rudi( nyuma)?|retour|reviens|رجوع|ارجع|ddayo|subira inyuma)\b/],
  ['scroll_down', /\b(scroll|move|go) down\b|\bshuka\b|\bdescend(s|re)?\b|انزل/],
  ['scroll_up', /\b(scroll|move|go) up\b|\bpanda juu\b|\bmonte(r)?\b|اصعد/],
  ['open_result', /\b(open|show( me)?|see|view|select|choose|pick|fungua|nionyeshe|chagua|ouvre|ouvrir|montre|choisis|افتح|اعرض|اختر|ggulawo|fungura)\b/],
];

const ORDINALS = [
  [1, /\b(first|1st|number one|ya kwanza|kwanza|moja|premier|première|الأول|الاول|ekisooka|cya mbere)\b|^(the )?one$/],
  [2, /\b(second|2nd|two|number two|ya pili|pili|mbili|deuxi[eè]me|second|deux|الثاني|اثنان|eky'okubiri|bibiri|cya kabiri|kabiri)\b/],
  [3, /\b(third|3rd|three|number three|ya tatu|tatu|troisi[eè]me|trois|الثالث|ثلاثة|eky'okusatu|bisatu|cya gatatu|gatatu)\b/],
  [4, /\b(fourth|4th|four|ya nne|nne|quatri[eè]me|quatre|الرابع|أربعة|eky'okuna|cya kane)\b/],
  [5, /\b(fifth|5th|five|ya tano|tano|cinqui[eè]me|cinq|الخامس|خمسة|eky'okutaano|cya gatanu)\b/],
  [-1, /\b(last|last one|ya mwisho|dernier|derni[eè]re|الأخير|ekisembayo|cya nyuma)\b/],
];
const LANGUAGE_WORDS = [
  ['sw', /swahili|kiswahili/], ['lg', /luganda/], ['rw', /kinyarwanda/], ['fr', /french|fran[cç]ais|kifaransa/],
  ['ar', /arabic|arabe|kiarabu|العربية/], ['en', /english|anglais|kiingereza|الإنجليزية/],
];
const SEARCH_LEAD = /^(please |can you |could you |kindly |tafadhali |s'il te pla[iî]t |من فضلك )?(find( me)?|search( for)?|look(ing)? for|show me|i (want|need|am looking for)|i'?m looking for|get me|do you have|nataka|natafuta|tafuta|nitafutie|nionyeshe|je (veux|cherche)|cherche|trouve(-moi)?|montre[- ]moi|avez-vous|ابحث عن|أريد|أبحث عن|هل لديكم|njagala|noonya|ndashaka|shakisha|mfite)\s+/;
const FILLER = /\b(a|an|the|some|any|please|for me|kwa ajili yangu|tafadhali|s'il (te|vous) pla[iî]t|un|une|des|du|de la|le|la|les|من فضلك)\b/g;

export function parseOrdinal(text) {
  const number = text.match(/\b(?:number|no\.?|namba|num[eé]ro|رقم)\s*(\d{1,2})\b/);
  if (number) return Number(number[1]);
  // "the second one" means 2: the earliest ordinal word wins.
  let best = null;
  for (const [value, pattern] of ORDINALS) {
    const match = pattern.exec(text);
    if (match && (!best || match.index < best.at)) best = { value, at: match.index };
  }
  return best ? best.value : null;
}
const QUANTITY_PHRASE = /\b(\d{1,2}|two|three|four|five|mbili|tatu|nne|tano|deux|trois|quatre|cinq)\s+(of (them|it|these)|pieces?|pcs|items?|units?|vipande|pi[eè]ces?)\b/;

function parseQuantity(text) {
  const match = text.match(/\b(\d{1,2})\s*(pieces?|pcs|items?|units?|of (them|it)|vipande|pi[eè]ces?)\b|\b(?:quantity|qty|idadi)\s*(\d{1,2})\b|\b(two|three|four|five|mbili|tatu|nne|tano|deux|trois|quatre|cinq)\s+(of (them|it)|pieces?|vipande|pi[eè]ces?)\b/);
  if (!match) return 1;
  const words = { two: 2, three: 3, four: 4, five: 5, mbili: 2, tatu: 3, nne: 4, tano: 5, deux: 2, trois: 3, quatre: 4, cinq: 5 };
  return Math.min(99, Math.max(1, Number(match[1] || match[4]) || words[match[5]] || 1));
}

const GENERIC = /\b(show|me|ones?|them|it|these|those|options?|items?|products?|stuff|things?)\b/g;

function cleanQuery(text) {
  return text.replace(SEARCH_LEAD, '').replace(FILLER, ' ').replace(GENERIC, ' ').replace(/[^\p{L}\p{N}\s'-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

// Fast, model-free understanding of the most common commands.
export function parseCommand(text, { hasResults = false, onProduct = false } = {}) {
  const clean = normalizeText(text);
  if (!clean) return { intent: 'unknown', confidence: 0 };
  const { maxPrice, rest } = parseBudget(clean);
  for (const [intent, pattern] of LEXICON) {
    if (!pattern.test(rest)) continue;
    if (intent === 'set_language') {
      const language = LANGUAGE_WORDS.find(([, words]) => words.test(rest))?.[0];
      if (language) return { intent, language, confidence: 0.95 };
      continue;
    }
    if (intent === 'open_result') {
      const index = parseOrdinal(rest);
      if (index) return { intent, index, confidence: 0.9 };
      if (/\b(cart|kikapu|panier|السلة)\b/.test(rest)) return { intent: 'open_cart', confidence: 0.9 };
      continue; // "show me shoes" is a search, handled below.
    }
    if (intent === 'price_alert' || intent === 'stock_alert') return { intent, index: parseOrdinal(rest), confidence: 0.9 };
    if (intent === 'add_to_cart' || intent === 'buy_now') {
      return { intent, index: parseOrdinal(rest.replace(QUANTITY_PHRASE, ' ')), quantity: parseQuantity(rest), confidence: 0.9 };
    }
    if (intent === 'cheaper') {
      const query = cleanQuery(rest.replace(pattern, ' '));
      return { intent, query, maxPrice, confidence: 0.85 };
    }
    return { intent, confidence: 0.9 };
  }
  if (hasResults || onProduct) {
    const index = parseOrdinal(clean);
    if (index && clean.split(' ').length <= 4) return { intent: 'open_result', index, confidence: 0.75 };
  }
  const query = cleanQuery(rest);
  const searchLead = SEARCH_LEAD.test(rest);
  if (query && (searchLead || maxPrice || query.split(' ').length <= 6)) {
    return { intent: 'search', query, maxPrice, confidence: searchLead || maxPrice ? 0.85 : 0.55 };
  }
  return { intent: 'unknown', query, maxPrice, confidence: 0.2 };
}

export function detectLanguage(text, fallback = 'en') {
  const value = String(text || '');
  if (/[\u0600-\u06FF]/.test(value)) return 'ar';
  const lower = normalizeText(value);
  const score = {
    sw: (lower.match(/\b(nataka|tafuta|habari|kikapu|lipa|bei|nunua|nionyeshe|ya|kwa|na|ni|chini|sawa|ndiyo|hapana|tafadhali|duka|kuuza|simu|viatu)\b/g) || []).length,
    fr: (lower.match(/\b(je|veux|cherche|bonjour|panier|payer|prix|moins|le|la|les|des|une|oui|non|s'il|vendre|acheter)\b/g) || []).length,
    lg: (lower.match(/\b(njagala|oli|otya|gyebale|nnyamba|okutunda|kkapu|ssente|webale|nedda|ddala|kati)\b/g) || []).length,
    rw: (lower.match(/\b(ndashaka|muraho|amafaranga|igitebo|gucuruza|yego|oya|murakoze|mfasha|ubu)\b/g) || []).length,
  };
  const [best, hits] = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
  return hits > 0 ? best : (ASSISTANT_LANGUAGES[fallback] ? fallback : 'en');
}

const translationCache = new Map();
const translationTasks = new Map();
const TRANSLATION_TTL_MS = 12 * 60 * 60_000;
const TRANSLATION_WAIT_MS = 2_000;

// The phrase table in the visitor's language. Four languages are written by
// hand; others are translated once by the configured model and cached. Nobody
// waits long for that: until it is ready these fixed phrases are in English,
// while the conversation itself is already in the visitor's language.
export async function phrasesFor(language, { translate = translatePhrases } = {}) {
  const code = String(language || 'en').toLowerCase().slice(0, 8);
  if (HANDWRITTEN.has(code)) return { language: code, phrases: PHRASES[code], translated: false };
  const cached = translationCache.get(code);
  if (cached && cached.expiresAt > Date.now()) return { language: code, phrases: cached.phrases, translated: true };
  if (!translationTasks.has(code)) {
    translationTasks.set(code, Promise.resolve().then(() => translate(code)).then(value => {
      const phrases = checkedPhrases(value);
      translationCache.set(code, { phrases, expiresAt: Date.now() + TRANSLATION_TTL_MS });
      return phrases;
    }).catch(() => null).finally(() => translationTasks.delete(code)));
  }
  let timer;
  const phrases = await Promise.race([translationTasks.get(code), new Promise(resolve => { timer = setTimeout(resolve, TRANSLATION_WAIT_MS, null); })]);
  clearTimeout(timer);
  return phrases ? { language: code, phrases, translated: true } : { language: 'en', phrases: PHRASES.en, translated: false };
}

async function translatePhrases(code) {
  const model = await configuredModel('chat', { role: 'customer' });
  if (!providerConfigured(model)) throw new AppError('Translation needs an AI provider.', 503, 'AI_PROVIDER_UNAVAILABLE');
  const name = ASSISTANT_LANGUAGES[code]?.name || code;
  const generated = await generateJson({
    model,
    instructions: `Translate every value of this JSON object from English into ${name} (language code ${code}). Keep each key unchanged. Keep {placeholders} exactly as written. Use warm, simple, everyday words a first-time online shopper understands. Keep brand names Classic Mart and Classic unchanged.`,
    input: JSON.stringify(PHRASES.en),
    schemaHint: 'an object with exactly the same keys, each value a string',
    maxOutputChars: 40000,
    effort: 'low',
  });
  return generated.value || {};
}

// A translated phrase is used only if it keeps every placeholder; otherwise
// that one phrase stays in English.
function checkedPhrases(value) {
  const phrases = {};
  for (const key of PHRASE_KEYS) {
    const text = typeof value?.[key] === 'string' ? value[key].trim().slice(0, 600) : '';
    const slots = PHRASES.en[key].match(/\{[a-z]+\}/g) || [];
    phrases[key] = text && slots.every(slot => text.includes(slot)) ? text : PHRASES.en[key];
  }
  return phrases;
}

export function fill(template, values = {}) {
  return String(template || '').replace(/\{([a-z]+)\}/g, (_, key) => String(values[key] ?? ''));
}

function productCard(product, country) {
  return {
    id: product.id, name: product.name, price: product.price, currency: product.currency, stock: product.stock,
    image: product.image || '', variantId: product.variantId || '', seller: product.seller?.name || '',
    options: (product.variants || []).filter(row => row.stock > 0).length,
    href: `/products/${encodeURIComponent(product.id)}?country=${encodeURIComponent(country.code)}`,
  };
}

function formatMoney(value, country) {
  try { return new Intl.NumberFormat(country.locale || 'en', { style: 'currency', currency: country.currency, maximumFractionDigits: 0 }).format(value); }
  catch { return `${country.currency} ${Math.round(value).toLocaleString('en')}`; }
}

const NAVIGATION = {
  open_cart: { href: '/cart', phrase: 'cart' },
  checkout: { href: '/checkout', phrase: 'checkout', mode: 'checkout' },
  track_order: { href: '/track-order', phrase: 'track' },
  orders: { href: '/orders', phrase: 'orders' },
  sell: { href: '/signup?role=seller', phrase: 'sell', mode: 'seller_signup' },
  wishlist: { href: '/wishlist', phrase: 'wishlist' },
  compare: { href: '/compare', phrase: 'compare' },
  support: { href: '/help', phrase: 'support' },
  home: { href: '/', phrase: 'home' },
  share_cart: { href: '/cart', phrase: 'share_cart', mode: 'share_cart' },
};
const EASE = { bigger_text: ['large', 'ease_large'], high_contrast: ['contrast', 'ease_contrast'], data_saver: ['saver', 'ease_saver'], normal_view: ['normal', 'ease_normal'] };

const commandSchema = z.object({
  text: z.string().trim().min(1).max(500),
  language: z.string().trim().max(8).optional().default(''),
  context: z.object({
    path: z.string().trim().max(300).optional().default('/'),
    productId: z.string().trim().max(80).optional().default(''),
    lastQuery: z.string().trim().max(120).optional().default(''),
    lastMaxPrice: z.number().positive().nullable().optional().default(null),
    resultCount: z.number().int().min(0).max(48).optional().default(0),
    signedIn: z.boolean().optional().default(false),
    seller: z.boolean().optional().default(false),
    // The conversation so far, the numbered cards on screen and the cart, as the page or chat shows them.
    history: z.array(z.object({ role: z.enum(['shopper', 'assistant']), text: z.string().trim().max(2000) })).max(40).optional().default([]),
    results: z.array(z.object({ id: z.string().trim().max(80), name: z.string().trim().max(200), price: z.number().nonnegative().nullable().optional().default(null), options: z.number().int().min(0).optional().default(0) })).max(48).optional().default([]),
    cart: z.array(z.object({ name: z.string().trim().max(200), quantity: z.number().int().min(0).max(999), productId: z.string().trim().max(80).optional().default(''), variantId: z.string().trim().max(80).optional().default('') })).max(50).optional().default([]),
    // The form question on screen, when the shopper asks something else half way through a form.
    asking: z.string().trim().max(200).optional().default(''),
    // Checkout is waiting for a plain yes or no to the total it read out.
    confirming: z.boolean().optional().default(false),
  }).optional().default({}),
});

export function parseAssistantInput(body) { return commandSchema.parse(body); }

// Commands that mean one thing however they are said, when that is all that was said.
const INSTANT = new Set(['stop', 'back', 'scroll_down', 'scroll_up', 'open_cart', 'checkout', 'home', 'wishlist', 'orders', 'track_order', 'sell', 'list_product', 'share_cart', 'set_language',
  'read_page', 'fill_form', 'more', 'open_result', 'add_to_cart', 'buy_now', 'buy_again', 'price_alert', 'stock_alert', 'invite_friend', 'seller_summary', 'seller_tips',
  'bigger_text', 'high_contrast', 'data_saver', 'normal_view']);
const MORE_THAN_A_COMMAND = /[?؟]|\b(but|and|then|if|instead|because|don'?t|not|why|how (much|long|many|do|can|does)|which|should|lakini|kisha|kama|sio|kwa nini|gani|mais|puis|si|pas|pourquoi|quel(le)?s?|combien)\b|لكن|ثم|لماذا|كم/i;

/** True when a short command can be carried out at once, without asking the model. */
export function isInstantCommand(text, parsed, context = {}) {
  if (context.confirming) return true;
  if (parsed.intent === 'help') return /^\S+$|^what can you do/i.test(text.trim());
  if (!INSTANT.has(parsed.intent) || parsed.confidence < 0.85) return false;
  if (text.trim().split(/\s+/).length > 7 || MORE_THAN_A_COMMAND.test(text)) return false;
  if (parsed.intent === 'more') return Boolean(context.lastQuery);
  if (['open_result', 'add_to_cart', 'buy_now', 'price_alert', 'stock_alert'].includes(parsed.intent)) {
    // "Add it" is clear with a product open or one card showing. Sizes and colours need a question first.
    const index = parsed.index ?? null;
    if (index === null) return Boolean(context.productId) && !['add_to_cart', 'buy_now'].includes(parsed.intent) || (!context.productId && context.resultCount === 1 && !(context.results?.[0]?.options > 1));
    const card = context.results?.at(index === -1 ? -1 : index - 1);
    return index <= (context.resultCount || 0) && (parsed.intent === 'open_result' || !(card?.options > 1));
  }
  return true;
}

// Turn one spoken or typed command into words to say and actions for the page.
// `onEvent` hears the answer while it is being written (see runShopAgent).
export async function handleCommand(request, input, { search = searchStorefront, agent = runShopAgent, onEvent = () => {}, signal = null } = {}) {
  const { text } = input;
  const context = { resultCount: 0, ...input.context };
  if (detectPromptInjection(text).flagged) throw new AppError('Classic cannot follow that request.', 422, 'AI_INPUT_BLOCKED');
  let language = ASSISTANT_LANGUAGES[input.language] ? input.language : detectLanguage(text);
  let parsed = parseCommand(text, { hasResults: context.resultCount > 0, onProduct: Boolean(context.productId) });
  let modelSay = '';
  if (!isInstantCommand(text, parsed, context)) {
    // "Find black shoes under 50k" is searched while the model reads it, so the cards come first.
    const plain = parsed.intent === 'search' && parsed.confidence >= 0.8 && parsed.query.split(' ').length <= 3 && !MORE_THAN_A_COMMAND.test(text);
    try {
      const answer = await agent(request, { text, language, context, seed: plain ? { query: translateQuery(parsed.query), maxPrice: parsed.maxPrice } : null },
        { search, signal, onEvent: event => onEvent(event.products ? { ...event, products: event.products.map(product => productCard(product, request.country)) } : event) });
      if (answer) {
        if (ASSISTANT_LANGUAGES[answer.language]) language = answer.language;
        if (!answer.feature) return agentReply(request, answer, language);
        parsed = { intent: answer.feature.intent, index: null, productId: answer.feature.productId, name: answer.feature.name, confidence: 1 };
        modelSay = answer.say;
        if (answer.actions.length) {
          // "Add it and take me to checkout": the cart changes come before the page does.
          const next = await intentReply();
          const first = await agentReply(request, answer, language);
          return { ...next, say: modelSay || next.say, templates: { ...first.templates, ...next.templates }, actions: [...first.actions, ...next.actions], aiGenerated: true };
        }
      }
    } catch (error) {
      if (error.code === 'AI_INPUT_BLOCKED' || signal?.aborted) throw error;
      // A plain command or search still works. For a real question, say so instead of guessing.
      if (!plain && !(INSTANT.has(parsed.intent) && parsed.confidence >= 0.85)) {
        const { phrases } = await phrasesFor(language);
        return { intent: 'answer', language, say: phrases.ai_busy, products: [], actions: [], aiGenerated: false, aiFailed: true };
      }
    }
  }
  return intentReply();

  async function intentReply() {
    const { phrases } = await phrasesFor(language);
    // The product the model chose, by id, for the page to act on.
    const chosen = parsed.productId ? { productId: parsed.productId, name: parsed.name } : {};
    const say = (key, values) => fill(phrases[key] || PHRASES.en[key], values);
    const reply = (key, values, extra = {}) => ({ intent: parsed.intent, language, say: modelSay && !extra.keepTemplate ? modelSay : say(key, values), actions: [], products: [], ...extra });

    if (NAVIGATION[parsed.intent]) {
      const target = NAVIGATION[parsed.intent];
      if (parsed.intent === 'sell' && context.seller) return reply('list_product', {}, { intent: 'list_product', actions: [{ type: 'navigate', href: '/seller/products/new', mode: 'list_product' }] });
      return reply(target.phrase, {}, { actions: [{ type: 'navigate', href: target.href, ...(target.mode ? { mode: target.mode } : {}) }] });
    }
    switch (parsed.intent) {
      case 'greet': return reply(context.resultCount || context.signedIn ? 'welcome_back' : 'welcome', {}, { keepTemplate: true });
      case 'help': return reply('help', {}, { keepTemplate: true });
      case 'stop': return reply('stop', {}, { actions: [{ type: 'stop' }] });
      case 'yes': return reply('placing', {}, { actions: [{ type: 'confirm' }], keepTemplate: true });
      case 'no': return reply('cancelled', {}, { actions: [{ type: 'decline' }], keepTemplate: true });
      case 'back': return reply('back', {}, { actions: [{ type: 'back' }] });
      case 'scroll_down': return { intent: parsed.intent, language, say: modelSay, actions: [{ type: 'scroll', direction: 'down' }], products: [] };
      case 'scroll_up': return { intent: parsed.intent, language, say: modelSay, actions: [{ type: 'scroll', direction: 'up' }], products: [] };
      case 'read_page': return { intent: parsed.intent, language, say: modelSay, actions: [{ type: 'read_page' }], products: [] };
      case 'fill_form': return { intent: parsed.intent, language, say: modelSay, actions: [{ type: 'fill_form' }], products: [] };
      case 'list_product': return reply('list_product', {}, { actions: [{ type: 'navigate', href: '/seller/products/new', mode: 'list_product' }] });
      // The page fetches the coach from the seller's own store with their access checks.
      case 'seller_summary':
      case 'seller_tips':
        if (!context.seller) return reply('seller_only', {}, { keepTemplate: true });
        return { intent: parsed.intent, language, say: modelSay, products: [], actions: [{ type: 'coach', focus: parsed.intent === 'seller_tips' ? 'tips' : 'summary' }],
          templates: { coach_summary: phrases.coach_summary, coach_good: phrases.coach_good, coach_tips: phrases.coach_tips } };
      // The page adds the shopper's own last order through their signed-in session.
      case 'buy_again':
        if (!context.signedIn) return reply('buy_again_guest', {}, { keepTemplate: true, actions: [{ type: 'navigate', href: '/login?next=%2Forders' }] });
        return { intent: parsed.intent, language, say: modelSay, products: [], actions: [{ type: 'buy_again' }],
          templates: { buy_again_done: phrases.buy_again_done, buy_again_none: phrases.buy_again_none } };
      case 'invite_friend':
        if (!context.signedIn) return reply('invite_guest', {}, { keepTemplate: true, actions: [{ type: 'navigate', href: '/signup' }] });
        return reply('invite', {}, { keepTemplate: true, actions: [{ type: 'navigate', href: '/account/rewards' }] });
      case 'bigger_text':
      case 'high_contrast':
      case 'data_saver':
      case 'normal_view': {
        const [setting, phrase] = EASE[parsed.intent];
        return reply(phrase, {}, { actions: [{ type: 'ease', setting }], keepTemplate: true });
      }
      case 'price_alert':
      case 'stock_alert': {
        if (parsed.index == null && !parsed.productId && !context.productId && !context.resultCount) return reply('which_product', {}, { keepTemplate: true });
        return { intent: parsed.intent, language, say: modelSay, products: [],
          actions: [{ type: 'alert', kind: parsed.intent === 'stock_alert' ? 'restock' : 'price_drop', index: parsed.index ?? null, ...chosen }],
          templates: { alert_price: phrases.alert_price, alert_stock: phrases.alert_stock, alert_email: phrases.alert_email, which_product: phrases.which_product } };
      }
      case 'set_language': {
        const next = ASSISTANT_LANGUAGES[parsed.language] ? parsed.language : language;
        const table = (await phrasesFor(next)).phrases;
        return { intent: parsed.intent, language: next, say: fill(table.language, { language: ASSISTANT_LANGUAGES[next].name }), actions: [{ type: 'set_language', language: next }], products: [] };
      }
      case 'open_result':
      case 'add_to_cart':
      case 'buy_now': {
        const index = parsed.index ?? null;
        if (index === null && !parsed.productId && !context.productId && !context.resultCount) return reply('which_product', {}, { keepTemplate: true });
        const type = { open_result: 'open_result', add_to_cart: 'add_to_cart', buy_now: 'buy_now' }[parsed.intent];
        // The page knows its results; it fills in the product name it acted on.
        return { intent: parsed.intent, language, say: modelSay, actions: [{ type, index, quantity: parsed.quantity || 1, ...chosen }], products: [],
          templates: { opening: phrases.opening, added: phrases.added, added_generic: phrases.added_generic, buying: phrases.buying, which_product: phrases.which_product } };
      }
      case 'more':
      case 'cheaper':
      case 'search':
      case 'unknown': {
        let query = parsed.query || '';
        let maxPrice = parsed.maxPrice ?? null;
        if (parsed.intent === 'more' || (parsed.intent === 'cheaper' && !query)) query = context.lastQuery;
        if (!query) return reply('not_understood', {}, { keepTemplate: true });
        const spokenQuery = query;
        query = translateQuery(query);
        const catalogue = await search(request.country, { query });
        let products = catalogue.products.filter(product => product.currency === request.country.currency && Number.isFinite(product.price) && product.price > 0 && product.stock > 0);
        if (parsed.intent === 'cheaper') {
          const ceiling = maxPrice || context.lastMaxPrice || null;
          products = products.sort((a, b) => a.price - b.price);
          if (ceiling) products = products.filter(product => product.price < ceiling);
          maxPrice = ceiling;
        }
        if (maxPrice) products = products.filter(product => product.price <= maxPrice);
        const offset = parsed.intent === 'more' ? context.resultCount : 0;
        const cards = products.slice(offset, offset + 8).map(product => productCard(product, request.country));
        const top = cards.slice(0, 3).map((product, position) => `${position + 1}. ${product.name}, ${formatMoney(product.price, request.country)}`).join('. ');
        const key = !cards.length ? 'found_none' : parsed.intent === 'more' ? 'more' : parsed.intent === 'cheaper' ? 'cheaper' : 'found';
        const message = key === 'found' || key === 'found_none' ? say(key, { count: cards.length, query: spokenQuery, top }) : `${say(key)} ${top}.`;
        return { intent: parsed.intent === 'unknown' ? 'search' : parsed.intent, language, say: message, products: cards, query, maxPrice,
          actions: [{ type: 'show_results', append: parsed.intent === 'more' }] };
      }
      default: return reply('not_understood', {}, { keepTemplate: true });
    }
  }
}

// The model's answer in the shape every page and chat already understands.
async function agentReply(request, answer, language) {
  const { phrases } = await phrasesFor(language);
  const products = answer.products.map(product => productCard(product, request.country));
  return {
    intent: answer.actions[0]?.type || 'answer', language, say: answer.say, products, query: answer.query, maxPrice: answer.maxPrice,
    actions: [...(products.length ? [{ type: 'show_results', append: false }] : []), ...answer.actions], suggestions: answer.suggestions, aiGenerated: true,
    templates: Object.fromEntries(['added', 'added_generic', 'buying', 'removed', 'quantity_set', 'cart_cleared', 'which_product'].map(key => [key, phrases[key]])),
  };
}

// Sellers describe a product in one sentence; the form gets a structured draft.
const draftSchema = z.object({
  title: z.string().trim().min(2).max(180),
  description: z.string().trim().max(5000).optional().default(''),
  price: z.number().positive().nullable().optional().default(null),
  quantity: z.number().int().min(0).max(1_000_000).nullable().optional().default(null),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).optional().default([]),
});

export function draftFromSpeech(text) {
  const clean = String(text || '').trim().slice(0, 1000);
  const number = '(\\d{1,3}(?:[,. ]\\d{3})+|\\d+(?:\\.\\d+)?)';
  const unit = '(k|thousand|elfu|m|million)';
  const currency = '(?:ugx|kes|tzs|rwf|shillings?|shs?\\.?|bob|francs?)';
  const priceMatch = clean.match(new RegExp(`(?:${currency}|price|bei|prix|at|for|kwa)\\s*${number}\\s*${unit}?\\b|${number}\\s*(?:${unit}\\b\\s*(?:${currency})?|${currency})`, 'i'));
  let price = null;
  if (priceMatch) {
    price = Number(String(priceMatch[1] || priceMatch[3]).replace(/[ ,]/g, ''));
    const unit = String(priceMatch[2] || priceMatch[4] || '').toLowerCase();
    if (['k', 'thousand', 'elfu'].includes(unit)) price *= 1000;
    if (['m', 'million'].includes(unit)) price *= 1_000_000;
    if (!Number.isFinite(price) || price <= 0) price = null;
  }
  const quantityMatch = clean.match(/(\d{1,6})\s*(?:in stock|pieces?|pcs|units?|available|vipande|pi[eè]ces?)/i);
  const title = clean.split(/[,.;]| at | for | price | bei | kwa /i)[0].replace(/^(i (have|sell|want to sell)|nina|nauza|je vends)\s+/i, '').trim().slice(0, 180);
  return draftSchema.parse({ title: title.length >= 2 ? title : clean.slice(0, 180) || 'New product', description: clean, price, quantity: quantityMatch ? Number(quantityMatch[1]) : null, tags: [] });
}

export async function productDraft(request, text) {
  if (detectPromptInjection(text).flagged) throw new AppError('Classic cannot follow that request.', 422, 'AI_INPUT_BLOCKED');
  const fallback = draftFromSpeech(text);
  const model = await configuredModel('chat', { country: request.country.code, role: 'seller' });
  if (!providerConfigured(model)) return { draft: fallback, aiGenerated: false };
  const sessionKeyHash = crypto.createHash('sha256').update(String(request.sessionID || request.ip || 'seller')).digest('hex');
  await assertAiQuota({ user: request.user, sessionKeyHash, country: request.country.code });
  try {
    const generated = await generateJson({
      model,
      instructions: 'A seller described a product they want to list, possibly in Luganda, Kiswahili, Kinyarwanda, French, Arabic or English. Write a clear English marketplace title (max 120 characters) and an honest 2 to 4 sentence description using only facts the seller stated. Extract the price as a number in the local currency and the stock quantity if stated. Suggest up to 6 short search tags. Never invent specifications, warranties or certifications.',
      input: JSON.stringify({ description: String(text).slice(0, 1000), currency: request.country.currency }),
      schemaHint: '{"title":string,"description":string,"price":number|null,"quantity":number|null,"tags":string[]}',
      maxOutputChars: 6000,
      effort: 'low',
    });
    const draft = draftSchema.parse(generated.value);
    await recordAiUsage({ feature: 'voice_product_draft', country: request.country.code, actorUserId: request.user?._id, sessionKeyHash, provider: generated.provider,
      model: generated.model, promptKey: 'voice_assistant.product_draft.v1', promptVersion: 1, inputChars: text.length, outputChars: JSON.stringify(draft).length,
      inputTokens: generated.inputTokens, outputTokens: generated.outputTokens, estimatedCostMicros: generated.estimatedCostMicros, latencyMs: generated.latencyMs,
      outcome: 'success', toolNames: ['product_draft'] }).catch(() => {});
    return { draft: { ...draft, price: draft.price ?? fallback.price, quantity: draft.quantity ?? fallback.quantity }, aiGenerated: true };
  } catch {
    return { draft: fallback, aiGenerated: false };
  }
}

/** What a shopper said in a short recording, for browsers without their own speech recognition. */
export async function hearShopper(request, { buffer, mimetype }) {
  const sessionKeyHash = crypto.createHash('sha256').update(String(request.session?.cartKey || request.sessionID || request.ip || 'anonymous')).digest('hex');
  const country = request.country.code;
  await assertAiQuota({ user: request.user, sessionKeyHash, country });
  const heard = await transcribeAudio({ buffer, contentType: mimetype, prompt: `A shopper in ${request.country.name || country} talking to an online shop in English, Kiswahili, Luganda, Kinyarwanda, French or Arabic.` });
  await recordAiUsage({ feature: 'voice_listen', country, actorUserId: request.user?._id, sessionKeyHash, provider: heard.provider, model: heard.model, outputChars: heard.text.length,
    estimatedCostMicros: heard.estimatedCostMicros, latencyMs: heard.latencyMs, outcome: 'success', toolNames: ['transcribe'] }).catch(() => {});
  return heard.text.slice(0, 500);
}

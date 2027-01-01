# Order by SMS and USSD

Shoppers with any phone, smartphone or not, can shop Classic Mart without data:

- **SMS**: text what you want ("rice 5kg", "phone under 500,000") to the shop's
  number. The reply lists products with numbers; answer with a number to see
  one, add it to the cart or buy it. "Pay" sends a private link to pay on the
  site with Mobile Money or card.
- **USSD**: dial the shop's code (for example `*284*55#`). Menus offer Find
  products, My cart, My orders and Language. Choosing Buy now or Pay sends the
  pay link by SMS, because a USSD screen cannot open links.

Both use the same chat as Shop on WhatsApp (see `WHATSAPP.md`), in English,
Kiswahili, Luganda, French or Arabic. SMS and USSD share one cart per phone
number, so a shopper can search by SMS and pay from a USSD menu.

The feature stays off until Africa's Talking is configured. While it is off, the
callback URLs answer 404 and nothing about SMS or USSD shopping is shown.

## What you need from Africa's Talking

1. An Africa's Talking account (account.africastalking.com) with a live app.
   The app's name is the **username**; create an **API key** in its settings.
2. A **shortcode** (or a dedicated two-way number) for incoming SMS, in each
   country you sell in. Africa's Talking arranges this with the networks.
3. A **USSD service code** (shared like `*384*1234#` or dedicated) if you want
   USSD. Africa's Talking's "go live" process covers the network approvals.

Delivery of the reply SMS costs the normal Africa's Talking rate per message.

## Settings

Put these in the private runtime environment of the web process and restart it:

```dotenv
AFRICASTALKING_USERNAME=          # the app name
AFRICASTALKING_API_KEY=
AFRICASTALKING_CALLBACK_TOKEN=    # openssl rand -hex 32 (at least 24 characters)
AFRICASTALKING_SENDER_ID=         # your shortcode, so replies come from it
AFRICASTALKING_SMS_NUMBER=        # shown on the site, e.g. 6789
AFRICASTALKING_USSD_CODE=         # shown on the site, e.g. *284*55#
# Optional
AFRICASTALKING_BASE_URL=https://api.africastalking.com
AFRICASTALKING_TIMEOUT_MS=10000
```

Africa's Talking callbacks carry no signature, so the callback token in the URL
is what proves a call is genuine. Keep it secret, never put it in Git or chat,
and change it (and both callback URLs) if it leaks. Request logs record the
route pattern only, never the token.

## Callback URLs

In the Africa's Talking dashboard, with `TOKEN` replaced by your callback token:

- **SMS > Inbox / Callback URLs > Incoming messages**:
  `https://classic-mart.com/webhooks/sms/TOKEN`
- **USSD > Service codes > Callback URL**:
  `https://classic-mart.com/webhooks/ussd/TOKEN`

## How it behaves

- Phone numbers are stored only as a keyed hash; chats are deleted 30 days after
  the last message. Each incoming SMS is answered once even if delivered twice.
- A reply SMS is at most four SMS parts. A USSD screen is at most 180
  characters and shows up to five choices, plus "0. Menu" to go back.
- One phone number can send up to 60 messages an hour; after that it gets one
  "please wait" reply.
- The shopper's market comes from their phone number's country code. Prices
  and stock are the live site prices. Payment always happens on the site.
- "My orders" lists orders placed with that phone number in the last 180 days,
  status only. Gift orders are never shown.

## Check it is working

1. Text "Hi" to the shortcode. You should get the welcome and a numbered menu.
2. Text "rice" (or a product you sell), then a number, then the number for
   Buy now. You should get an SMS with a link; the cart page says
   "Your cart from SMS".
3. Dial the USSD code. You should see the menu; 1, then a product name, then a
   number, then Buy now should end with "We sent you an SMS with a secure link".

If nothing arrives, check the web logs for `SMS reply was not accepted` (API key,
username or sender ID problem) and the callback logs in the Africa's Talking
dashboard (404 means the token in the URL does not match).

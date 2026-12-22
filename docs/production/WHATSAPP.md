# Shop on WhatsApp

Shoppers message the Classic Mart WhatsApp number and shop in a normal chat:
they type what they want in their own words (English, Kiswahili, Luganda,
French or Arabic), pick a product from a list, add it to a cart and get a
private link to pay on the site with Mobile Money or card. No account is needed.
Buyers who tick "Send my order updates on WhatsApp" at checkout get a WhatsApp
message when their order is confirmed, paid, being prepared, on the way,
delivered, cancelled or refunded.

The feature stays off until all four required settings are present. While it
is off, `/webhooks/whatsapp` answers 404, no "Shop on WhatsApp" link or
checkout tick box is shown, and the worker sends nothing.

## What you need from Meta

1. A Meta Business account (business.facebook.com) and a Meta developer app
   with the **WhatsApp** product added.
2. A phone number registered to the WhatsApp Business Platform. It cannot be a
   number that is also logged in to the WhatsApp or WhatsApp Business phone app.
3. A **System user access token** with `whatsapp_business_messaging` and
   `whatsapp_business_management` permissions. Do not use the 24-hour test
   token in production.
4. One approved **Utility** message template for order updates (see below).

## Settings

Put these in the private runtime environment of both the web and worker
processes, then restart them. Never put them in Git, browser JavaScript or chat.

```dotenv
WHATSAPP_ACCESS_TOKEN=          # system user token
WHATSAPP_PHONE_NUMBER_ID=       # "Phone number ID" in WhatsApp > API setup
WHATSAPP_APP_SECRET=            # App settings > Basic > App secret
WHATSAPP_VERIFY_TOKEN=          # any long random text you choose
WHATSAPP_DISPLAY_NUMBER=256700000000   # the number shoppers message, digits only
WHATSAPP_ORDER_TEMPLATE=order_update
WHATSAPP_TEMPLATE_LANGUAGE=en
# Optional
WHATSAPP_GRAPH_VERSION=v26.0
WHATSAPP_TIMEOUT_MS=10000
```

Make the verify token with `openssl rand -hex 32`. The app secret is used to
check Meta's signature on every webhook call; requests without a valid
`X-Hub-Signature-256` are refused with 401.

## Connect the webhook

In the developer app, open **WhatsApp > Configuration**:

- Callback URL: `https://classic-mart.com/webhooks/whatsapp`
- Verify token: the same value as `WHATSAPP_VERIFY_TOKEN`
- Click **Verify and save**, then subscribe to the **messages** field.

Meta then sends a GET with `hub.challenge`; the server answers with the
challenge only when the verify token matches.

## The order update template

WhatsApp allows free-form replies only within 24 hours of the shopper's last
message. After that, order updates use the approved template. Create it in
**WhatsApp Manager > Message templates**:

- Category: **Utility**
- Name: `order_update` (or set `WHATSAPP_ORDER_TEMPLATE`)
- Language: English (or set `WHATSAPP_TEMPLATE_LANGUAGE`, for example `sw`)
- Body, with exactly two variables:

  > Your Classic Mart order {{1}} is {{2}}. Track it at classic-mart.com/track-order

`{{1}}` is the order number and `{{2}}` the status in words, such as
"on the way to you". Until Meta approves the template, updates outside the
24-hour window fail and are retried up to three times, then stop for that order.

## How it behaves

- Phone numbers are stored only as a keyed hash. Each conversation is kept for
  30 days after the last message and then deleted automatically.
- Each incoming message is answered once, even when Meta delivers it again.
  Messages older than 24 hours are ignored.
- One phone number can send up to 60 messages an hour; after that it gets one
  "please wait" reply and further messages are ignored until the hour passes.
- Voice notes, photos and stickers get a reply asking the shopper to type.
- The shopper's market comes from their phone number's country code (Uganda
  when that market is not open). Prices and stock are the live site prices.
- Payment never happens inside WhatsApp. The cart becomes a private link
  (valid 7 days) to the site's normal checkout, with the phone number filled in
  and the WhatsApp updates box already ticked.
- "My orders" lists orders placed with that phone number in the last 180 days,
  status only. Gift orders are never shown, so a surprise stays a surprise.

## Check it is working

1. Message the number "Hi". You should get the welcome and three buttons.
2. Type "phone" (or any product you sell). You should get a list.
3. Pick one, tap **Buy now** and open the link. The cart page should say
   "Your cart from WhatsApp".
4. Place a test order with the WhatsApp box ticked and move it to processing
   in the seller dashboard. Within a maintenance cycle the buyer gets an update.

If nothing arrives, check the web logs for `WhatsApp message was not accepted`
(token, phone number ID or template problem) and the webhook's recent deliveries
in the developer app (401 means the app secret does not match).

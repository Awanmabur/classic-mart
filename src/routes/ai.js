import { Router } from 'express';
import rateLimit from '../middleware/rate-limit.js';
import multer from 'multer';
import sharp from 'sharp';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { verifyDeferredCsrf } from '../middleware/csrf.js';
import { noStore } from '../middleware/request.js';
import { featureContext } from '../middleware/feature-context.js';
import { setFlash } from '../middleware/view.js';
import {
  applyCartDraft, askClassic, hybridSearch, latestReviewSummary, recommendationsFor, similarProducts,
  submitAiFeedback,
} from '../services/ai.js';
import { describeImage, supportedAudioType, transcriptionConfigured } from '../services/ai-provider.js';
import { visualSearchProducts } from '../services/visual-search.js';
import { scanUpload } from '../services/malware.js';
import { assertOptionalProcessing } from '../services/optional-processing.js';
import { randomToken } from '../core/crypto.js';
import { platformGuide, guideIntent } from '../services/platform-guide.js';
import { env } from '../config/env.js';
import { requireAuth } from '../middleware/auth.js';
import { ASSISTANT_LANGUAGES, handleCommand, hearShopper, parseAssistantInput, phrasesFor, productDraft } from '../services/voice-assistant.js';

const router=Router();
const aiLimit=rateLimit({ scope: 'ai:1',windowMs:60_000,limit:20,standardHeaders:'draft-8',legacyHeaders:false});
const imageUpload=multer({storage:multer.memoryStorage(),limits: {fileSize:5*1024*1024,files:1,fields:4, fieldArrayIndexLimit: 16 },fileFilter(_req,file,cb){if(!['image/jpeg','image/png','image/webp','image/avif'].includes(file.mimetype))return cb(new AppError('Upload a JPEG, PNG, WebP or AVIF image.',422,'AI_IMAGE_TYPE_INVALID'));cb(null,true);}}).single('image');
const VISION_FALLBACK_CODES=new Set(['AI_PROVIDER_UNAVAILABLE','AI_VISION_UNAVAILABLE','AI_PROVIDER_ERROR','AI_PROVIDER_TIMEOUT']);
function requireAiFeature(key){return (req,_res,next)=>req.features?.[key]===false?next(new AppError('This Classic AI feature is not enabled for your account/country.',404,'AI_FEATURE_DISABLED')):next();}

// Create anonymous CSRF state only after the visitor opens the helper. Ordinary
// public page visits remain cacheable and do not create a session for the widget.
router.get('/api/v1/ai/guide/session',noStore,aiLimit,featureContext,requireAiFeature('classic_ai.ask'),(req,res)=>{
  req.session.csrfToken ||= randomToken();
  res.json({csrfToken:req.session.csrfToken,country:req.country.code,locale:req.country.locale||'en',aiConfigured:Boolean(env.ai.provider!=='disabled'&&env.ai.chatModel&&env.ai.apiKey)});
});
router.post('/api/v1/ai/guide',noStore,aiLimit,featureContext,requireAiFeature('classic_ai.ask'),async(req,res,next)=>{
  try {
    const input=z.object({message:z.string().trim().min(2).max(2000),detailed:z.boolean().optional().default(false)}).parse(req.body);
    if(input.detailed&&!guideIntent(input.message,req.country.currency).destination){
      const result=await askClassic(req,input.message);
      return res.json({...result,links:[{label:'Ask Classic AI',href:'/ask-classic'}],country:req.country.code,
        products:result.products.slice(0,5).map(p=>({id:p.id,name:p.name,price:p.price,currency:p.currency,stock:p.stock,href:`/products/${encodeURIComponent(p.id)}?country=${req.country.code}`,seller:p.seller?.name||''}))});
    }
    return res.json(await platformGuide(req,input.message));
  }catch(error){next(error);}
});

// Classic Assistant: the voice concierge on every page. The session call only
// runs after the visitor first talks to it, so ordinary page views stay cacheable.
const assistantLimit=rateLimit({ scope: 'ai:assistant',windowMs:60_000,limit:40,standardHeaders:'draft-8',legacyHeaders:false});
const isSeller=user=>String(user?.role||'')==='seller';
router.get('/api/v1/assistant/session',noStore,assistantLimit,async(req,res,next)=>{
  try{
    req.session.csrfToken ||= randomToken();
    const language=z.string().trim().max(8).optional().default('en').parse(req.query.language||undefined);
    const table=await phrasesFor(language);
    res.json({csrfToken:req.session.csrfToken,country:{code:req.country.code,name:req.country.name,currency:req.country.currency,locale:req.country.locale||'en'},
      languages:Object.entries(ASSISTANT_LANGUAGES).map(([code,row])=>({code,name:row.name,speech:row.speech})),
      language:table.language,phrases:table.phrases,signedIn:Boolean(req.user),seller:isSeller(req.user),canHear:transcriptionConfigured(),firstName:String(req.user?.name||'').split(/\s+/)[0].slice(0,40),
      aiConfigured:Boolean(env.ai.provider!=='disabled'&&env.ai.chatModel&&env.ai.apiKey)});
  }catch(error){next(error);}
});
router.post('/api/v1/assistant/command',noStore,assistantLimit,async(req,res,next)=>{
  try{
    if(req.user)await assertOptionalProcessing(req.user._id);
    const input=parseAssistantInput(req.body);
    input.context={...input.context,signedIn:Boolean(req.user),seller:isSeller(req.user)};
    if(!req.accepts('json')||!String(req.get('accept')||'').includes('application/x-ndjson'))return res.json(await handleCommand(req,input));
    // One JSON object a line, sent as the answer is written. no-transform keeps compression and proxies from holding it back.
    const left=new AbortController();
    res.on('close',()=>{if(!res.writableEnded)left.abort();});
    const line=value=>{if(!res.writableEnded&&!res.destroyed)res.write(`${JSON.stringify(value)}\n`);};
    const open=()=>{if(!res.headersSent)res.status(200).set({'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no'}).flushHeaders();};
    try{
      const reply=await handleCommand(req,input,{signal:left.signal,onEvent:event=>{open();line(event);}});
      open();line({type:'done',reply});res.end();
    }catch(error){
      if(left.signal.aborted)return undefined;
      if(!res.headersSent)throw error;
      line({type:'error',error:{message:error.expose===true?error.message:'Classic could not do that.',code:error.code||''}});res.end();
    }
  }catch(error){next(error);}
});
// For browsers that cannot hear speech themselves: a short recording becomes text. It is not kept.
const listenUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:2*1024*1024,files:1,fields:2,fieldArrayIndexLimit:4},fileFilter(_req,file,cb){cb(supportedAudioType(file.mimetype)?null:new AppError('That recording cannot be read.',422,'AI_AUDIO_INVALID'),true);}}).single('audio');
router.post('/api/v1/assistant/listen',noStore,assistantLimit,listenUpload,async(req,res,next)=>{
  try{
    verifyDeferredCsrf(req);
    if(req.user)await assertOptionalProcessing(req.user._id);
    if(!req.file?.buffer?.length)throw new AppError('Nothing was recorded.',422,'AI_AUDIO_INVALID');
    res.json({text:await hearShopper(req,req.file)});
  }catch(error){next(error);}
});
router.post('/api/v1/assistant/product-draft',noStore,assistantLimit,requireAuth,async(req,res,next)=>{
  try{
    if(!isSeller(req.user))throw new AppError('Only sellers can draft products.',403,'SELLER_REQUIRED');
    const {text}=z.object({text:z.string().trim().min(3).max(1000)}).parse(req.body);
    res.json(await productDraft(req,text));
  }catch(error){next(error);}
});

router.get('/ask-classic',noStore,featureContext,requireAiFeature('classic_ai.ask'),async(req,res,next)=>{try{const recommendations=await recommendationsFor(req,{limit:8});res.render('ask-classic',{result:null,recommendations,visualResults:[],question:''});}catch(e){next(e);}});

router.post('/ask-classic',noStore,aiLimit,featureContext,requireAiFeature('classic_ai.ask'),async(req,res,next)=>{try{const input=z.object({question:z.string().trim().min(2).max(2000)}).parse(req.body);const [result,recommendations]=await Promise.all([askClassic(req,input.question),recommendationsFor(req,{limit:8})]);res.render('ask-classic',{result,recommendations,visualResults:[],question:input.question});}catch(e){next(e);}});

router.post('/ask-classic/cart-drafts/:id/apply',noStore,async(req,res,next)=>{try{await applyCartDraft(req,req.params.id);setFlash(req,'success','AI cart draft was revalidated against live stock and added to your server cart.');res.redirect('/cart');}catch(e){next(e);}});

router.post('/api/v1/ai/feedback',aiLimit,async(req,res,next)=>{try{const input=z.object({usageId:z.string().min(4).max(120),rating:z.enum(['helpful','not_helpful','incorrect','unsafe']),comment:z.string().trim().max(1000).optional().default('')}).parse(req.body);res.status(201).json({feedback:await submitAiFeedback(req,input)});}catch(e){next(e);}});

router.post('/ask-classic/feedback',noStore,aiLimit,async(req,res,next)=>{try{const input=z.object({usageId:z.string().min(4).max(120),rating:z.enum(['helpful','not_helpful','incorrect','unsafe']),comment:z.string().trim().max(1000).optional().default('')}).parse(req.body);await submitAiFeedback(req,input);setFlash(req,'success','Thanks. Your AI feedback was recorded for evaluation.');res.redirect('/ask-classic');}catch(e){next(e);}});

router.get('/api/v1/ai/search',aiLimit,async(req,res,next)=>{try{if(req.user)await assertOptionalProcessing(req.user._id);const input=z.object({q:z.string().trim().min(1).max(120),category:z.string().max(100).optional().default(''),brand:z.string().max(100).optional().default(''),seller:z.string().max(100).optional().default('')}).parse(req.query);res.json(await hybridSearch(req.country,{query:input.q,category:input.category,brand:input.brand,seller:input.seller,limit:40}));}catch(e){next(e);}});

router.get('/api/v1/ai/products/:id/similar',aiLimit,async(req,res,next)=>{try{res.json({products:await similarProducts(req.country,req.params.id,{limit:12})});}catch(e){next(e);}});

router.get('/api/v1/ai/recommendations',aiLimit,async(req,res,next)=>{try{res.set('Cache-Control','private, no-store').json({products:await recommendationsFor(req,{limit:12})});}catch(e){next(e);}});

router.get('/api/v1/ai/products/:id/review-summary',aiLimit,async(req,res,next)=>{try{res.json({summary:await latestReviewSummary(req.country,req.params.id)});}catch(e){next(e);}});

router.post('/ask-classic/visual',noStore,aiLimit,featureContext,requireAiFeature('classic_ai.ask'),imageUpload,async(req,res,next)=>{try{verifyDeferredCsrf(req);if(req.user)await assertOptionalProcessing(req.user._id);if(!req.file?.buffer)throw new AppError('Choose a product image.',422,'AI_IMAGE_REQUIRED');await scanUpload(req.file.buffer);const normalized=await sharp(req.file.buffer,{failOn:'warning',limitInputPixels:25_000_000}).rotate().resize({width:768,height:768,fit:'inside',withoutEnlargement:true}).jpeg({quality:80}).toBuffer();// Without a configured vision model, match the photo against catalogue images
// instead of failing, so visual search always returns products.
let visualProducts,question='Visual search: products that look like your photo';
try{const described=await describeImage({dataUrl:`data:image/jpeg;base64,${normalized.toString('base64')}`,instructions:'Describe only visible product/category/style/material/color/function details useful for shopping search.',country:req.country.code,role:req.user?.role||'customer'});const results=await hybridSearch(req.country,{query:described.text,limit:16});visualProducts=results.products;question=`Visual search: ${described.text}`;}
catch(error){if(!VISION_FALLBACK_CODES.has(error?.code))throw error;visualProducts=await visualSearchProducts(req.country,normalized,{limit:16});}
const recommendations=await recommendationsFor(req,{limit:8});res.render('ask-classic',{result:null,recommendations,visualResults:visualProducts,question});}catch(e){next(e);}});

export default router;

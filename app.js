(() => {
    "use strict";
    const KEY = "stokmo.data.v1";
    const TAB_STATE_KEY = "stokmo.tab-state.v1";
    const PLAN_SELECTION_KEY = "stokmo.plan-selection.v1";
    const PLAN_CODES = new Set(["solo","croissance","reseau"]);
    function savedPlanSelection(email=""){
      try{
        const saved=JSON.parse(sessionStorage.getItem(PLAN_SELECTION_KEY)||"null");
        if(!saved||!PLAN_CODES.has(saved.code)||!Number.isFinite(saved.expiresAt)||saved.expiresAt<Date.now())return null;
        const savedEmail=typeof saved.email==="string"?saved.email.toLowerCase():"";
        const currentEmail=String(email||"").trim().toLowerCase();
        return savedEmail&&currentEmail&&savedEmail!==currentEmail?null:saved.code;
      }catch{return null}
    }
    function storePlanSelection(code,email=""){
      if(!PLAN_CODES.has(code))return;
      try{sessionStorage.setItem(PLAN_SELECTION_KEY,JSON.stringify({code,email:String(email||"").trim().toLowerCase(),expiresAt:Date.now()+7*24*60*60*1000}))}
      catch{}
    }
    function clearPlanSelection(){
      try{sessionStorage.removeItem(PLAN_SELECTION_KEY)}
      catch{}
    }
    const cloudConfig = window.STOKMO_SUPABASE_CONFIG;
    const CLOUD_TIMEOUT_MS = 9000;
    const CLOUD_WATCHDOG_MS = 8500;
    const timedFetch = (input, init={}) => {
      if(typeof AbortController==="undefined")return window.fetch(input,init);
      const controller=new AbortController(),externalSignal=init.signal;
      const abortFromExternal=()=>controller.abort();
      if(externalSignal?.aborted)controller.abort();
      else externalSignal?.addEventListener("abort",abortFromExternal,{once:true});
      const timeout=window.setTimeout(()=>controller.abort(),CLOUD_TIMEOUT_MS);
      return window.fetch(input,{...init,signal:controller.signal}).finally(()=>{
        window.clearTimeout(timeout);
        externalSignal?.removeEventListener("abort",abortFromExternal);
      });
    };
    const supabaseClient = window.supabase && cloudConfig?.url && cloudConfig?.publishableKey
      ? window.supabase.createClient(cloudConfig.url, cloudConfig.publishableKey,{global:{fetch:timedFetch}})
      : null;
    const money = n => `${Math.round(Number(n)||0).toLocaleString("fr-FR").replace(/\u202f/g," ")} FCFA`;
    const xofMoney = n => `${Math.round(Number(n)||0).toLocaleString("fr-FR").replace(/\u202f/g," ")} XOF`;
    const dateKey = value => {const date=value instanceof Date?value:new Date(value);return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`};
    const todayISO = () => dateKey(new Date());
    const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
    function ownerPasswordPolicyMessage(value){
      if(value.length<8)return "Le mot de passe doit contenir au moins 8 caractères.";
      if(value.length>128)return "Le mot de passe ne peut pas dépasser 128 caractères.";
      if(!/\p{Lu}/u.test(value))return "Ajoutez au moins une majuscule (A–Z).";
      if(!/[^\p{L}\p{N}\s]/u.test(value))return "Ajoutez au moins un caractère spécial, par exemple ! ou #.";
      return "";
    }
    function generateEmployeePassword(){
      const characterSets=["ABCDEFGHJKLMNPQRSTUVWXYZ","abcdefghijkmnpqrstuvwxyz","23456789","!@#$%&*+-_"];
      const randomIndex=length=>{
        const limit=Math.floor(0x100000000/length)*length;
        const value=new Uint32Array(1);
        do{window.crypto.getRandomValues(value)}while(value[0]>=limit);
        return value[0]%length;
      };
      const characters=characterSets.map(set=>set[randomIndex(set.length)]);
      const alphabet=characterSets.join("");
      while(characters.length<12)characters.push(alphabet[randomIndex(alphabet.length)]);
      for(let index=characters.length-1;index>0;index--){
        const swapIndex=randomIndex(index+1);
        [characters[index],characters[swapIndex]]=[characters[swapIndex],characters[index]];
      }
      return characters.join("");
    }
    const uid = prefix => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,6)}`;
    function uuid(){
      if(window.crypto?.randomUUID)return window.crypto.randomUUID();
      const bytes=new Uint8Array(16);
      if(window.crypto?.getRandomValues)window.crypto.getRandomValues(bytes);
      else for(let index=0;index<bytes.length;index++)bytes[index]=Math.floor(Math.random()*256);
      bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
      const hex=[...bytes].map(value=>value.toString(16).padStart(2,"0")).join("");
      return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
    }
    function pendingSaleStorageKey(shopId){return `stokmo.pending-sale.v1.${shopId}`}
    function readPendingCloudSale(shopId){
      if(pendingCloudSales.has(shopId))return pendingCloudSales.get(shopId);
      try{
        const pending=JSON.parse(sessionStorage.getItem(pendingSaleStorageKey(shopId))||"null");
        if(!pending)return null;
        if(typeof pending.key!=="string"||!pending.payload||pending.payload.p_shop_id!==shopId)throw new Error("La requête de vente en attente est invalide.");
        pendingCloudSales.set(shopId,pending);
        return pending;
      }catch(error){
        pendingSaleStorageError="La vente en attente n’a pas pu être restaurée. Réessayez après avoir actualisé la page.";
        pendingSaleStorageErrorShopId=shopId;
        return null;
      }
    }
    function savePendingCloudSale(shopId,pending){
      sessionStorage.setItem(pendingSaleStorageKey(shopId),JSON.stringify(pending));
      pendingCloudSales.set(shopId,pending);
      pendingSaleStorageError="";pendingSaleStorageErrorShopId="";
    }
    function clearPendingCloudSale(shopId){
      try{sessionStorage.removeItem(pendingSaleStorageKey(shopId));pendingCloudSales.delete(shopId);pendingSaleStorageError="";pendingSaleStorageErrorShopId=""}
      catch(error){
        pendingSaleStorageError="La vente est enregistrée, mais son marqueur de reprise n’a pas pu être supprimé. Actualisez la page avant toute nouvelle vente.";
        pendingSaleStorageErrorShopId=shopId;
      }
    }
    const dateLabel = value => new Date(value).toLocaleDateString("fr-FR",{day:"2-digit",month:"short",year:"numeric"});
    let db = load();
    const restoredTabState=loadTabState();
    let screen=restoredTabState.screen==="app"&&restoredTabState.cloudShopId?"cloud":restoredTabState.screen, view=restoredTabState.view, productFilter="Tous", productQuery="", posQuery="", cart=[], currentReceipt=null, chartInstances={}, pendingCloudShopId=restoredTabState.cloudShopId;
    let cloudUser=null, cloudShops=[], cloudActiveShop=null, cloudActiveRole="", cloudViewMode=restoredTabState.cloudViewMode, cloudLoginMode=restoredTabState.cloudLoginMode, cloudEmployeeUsername="", cloudEmployeeAccesses=[], cloudAccessLoadedForShop="", cloudAccessLoadingForShop="", cloudAccessLoadErrorForShop="", cloudCashSummary=null, cloudCashSummaryLoadedForShop="", cloudCashSummaryLoadingForShop="", cloudCashSummaryErrorForShop="", cloudCashHistory=[], cloudCashHistoryLoadedForShop="", cloudCashHistoryLoadingForShop="", cloudCashHistoryErrorForShop="", cloudShopRealtimeChannel=null, cloudRealtimePollTimer=null, cloudRealtimeRefreshTimer=null, cloudRealtimeRefreshInProgress=false, cloudRealtimeRefreshShopId="", cloudRealtimeRefreshPending=false, cloudSubscription=null, cloudSubscriptionPlans=[], cloudPayments=[], cloudSubscriptionNotifications=[], cloudBillingError="", cloudBillingReturn=new URLSearchParams(window.location.search).get("billing_return")==="1", cashCountDraft="", cashCountDraftRegisterId="", cashActionNotice="", cashActionNoticeType="success", cashOpenPrompt=false, posReturnFormState=null, cloudReturnShopId=null, cloudCreateDraft=null, lastLocalShopId=null, cloudNotice="", cloudNoticeType="error", cloudLoading=false, cloudAction="", cloudEmail="", cloudSessionChecked=false, cloudAuthMode=restoredTabState.cloudAuthMode, cloudCanResendConfirmation=false, cloudLoadingTimer=null, cloudTimedOut=false, cloudTimeoutAction="";
    let landingSelectedPlanCode=savedPlanSelection()||"croissance";
    let cloudCreatedEmployeeCredential=null;
    let cloudRecoveryMode="";
    const pendingCloudSales=new Map();
    let pendingSaleStorageError="",pendingSaleStorageErrorShopId="",checkoutInProgress=false;
    const legalDocuments={
      terms:{
        title:"Conditions d’utilisation",
        updated:"Dernière mise à jour : 6 décembre 2026",
        content:`<h3>1. Objet du service</h3>
          <p>Stokmo est une application web de gestion de caisse, de stock, de ventes, d’achats, de fournisseurs et de clôture de caisse, destinée aux commerçants et aux gérants de points de vente.</p>
          <h3>2. Compte gérant et accès employés</h3>
          <p>Le compte gérant est créé avec une adresse e-mail et un mot de passe de 8 à 128 caractères, comprenant au moins une majuscule et un caractère spécial (aucun chiffre n’est obligatoire). Le gérant est responsable de la confidentialité de ses identifiants, de leur utilisation et des informations enregistrées dans son espace.</p>
          <p>Le gérant peut créer des codes employés dans les limites de sa formule. Chaque code est rattaché à une boutique précise : l’employé travaille uniquement dans la boutique à laquelle son code est affecté. Le gérant demeure responsable de la gestion des accès, des actions effectuées dans son espace et des données qu’il saisit, notamment celles de ses employés et de ses clients.</p>
          <h3>3. Essai gratuit, formules et paiements</h3>
          <p>La première boutique créée par le gérant bénéficie d’un essai gratuit de 30 jours. Cet essai ne recommence pas lors de la création d’autres boutiques. À l’issue de l’essai, l’espace passe en lecture seule jusqu’à l’activation d’une formule payante.</p>
          <p>Les formules mensuelles sont Solo (5 000 XOF : 1 boutique et jusqu’à 2 codes employés par boutique), Croissance (10 000 XOF : jusqu’à 5 boutiques et des codes employés illimités par boutique) et Réseau (20 000 XOF : jusqu’à 10 boutiques et des codes employés illimités par boutique). Le paiement est effectué en XOF via un prestataire de paiement. Aucune somme n’est débitée automatiquement : le gérant initie chaque paiement et choisit sa formule. Une formule payée est activée pendant 30 jours à compter de la confirmation du paiement.</p>
          <p>Le nombre de boutiques et de codes employés dépend de la formule choisie. Une formule active permet de modifier les données des boutiques comprises dans ses limites.</p>
          <h3>4. Utilisation acceptable</h3>
          <p>L’utilisateur s’engage à fournir des informations exactes et à ne pas utiliser Stokmo à des fins frauduleuses, illégales ou susceptibles de compromettre la sécurité ou le fonctionnement du service.</p>
          <h3>5. Disponibilité et responsabilité</h3>
          <p>Stokmo met en œuvre des mesures raisonnables pour assurer le fonctionnement du service. Une disponibilité continue ne peut toutefois pas être garantie, notamment en cas de panne de réseau, d’intervention de maintenance ou d’incident touchant un prestataire technique. Il appartient au gérant de vérifier ses données de caisse et de conserver les justificatifs nécessaires à son activité.</p>
          <h3>6. Suspension, fermeture et contact</h3>
          <p>En cas de fraude, d’utilisation abusive ou de risque pour la sécurité du service, l’accès peut être suspendu ou fermé après examen de la situation. Le gérant peut demander la fermeture de son compte et la suppression des données associées en contactant Stokmo, sous réserve des obligations légales de conservation.</p>
          <p>Pour toute question, écrivez à <a href="mailto:contact.stokmo@gmail.com">contact.stokmo@gmail.com</a> ou appelez le <a href="tel:+2290150387418">+229 0150387418</a>.</p>`
      },
      privacy:{
        title:"Politique de confidentialité",
        updated:"Dernière mise à jour : 6 décembre 2026",
        content:`<h3>1. Données traitées</h3>
          <p>Stokmo traite les données nécessaires à la création des comptes et au fonctionnement des boutiques :</p>
          <ul>
            <li><strong>Compte gérant :</strong> adresse e-mail et mot de passe.</li>
            <li><strong>Activité des boutiques :</strong> noms et informations des boutiques, accès employés, produits, stocks, ventes, achats, fournisseurs, clients et opérations de caisse.</li>
            <li><strong>Abonnement :</strong> formule choisie, montant, devise, état et identifiants de transaction nécessaires à la facturation et à la prévention des doublons. Le prestataire de paiement reçoit les informations nécessaires au règlement.</li>
            <li><strong>Utilisation du service :</strong> informations nécessaires au fonctionnement du compte, à l’assistance et à la protection contre les utilisations abusives.</li>
          </ul>
          <p>Les mots de passe sont protégés et ne sont pas visibles par les autres utilisateurs. Les informations saisies dans une démonstration sans compte restent sur l’appareil utilisé et ne sont pas synchronisées avec un espace en ligne.</p>
          <h3>2. Pourquoi ces données sont utilisées</h3>
          <p>Les données servent à fournir et sécuriser les espaces gérants et employés, synchroniser les informations des boutiques, envoyer les messages indispensables au compte (par exemple la confirmation d’adresse e-mail), répondre aux demandes d’assistance et prévenir les abus. Les données commerciales ne sont pas vendues à des tiers à des fins publicitaires.</p>
          <h3>3. Protection des données</h3>
          <p>Stokmo prend des mesures pour protéger les informations contre les accès non autorisés, la perte, la divulgation ou la modification. L’accès est limité aux personnes autorisées et dépend de leur rôle dans le compte et la boutique.</p>
          <p>Aucun service numérique ne peut garantir une sécurité absolue. Les utilisateurs doivent protéger leurs identifiants et signaler rapidement toute utilisation suspecte.</p>
          <h3>4. Conservation et partage</h3>
          <p>Les données sont conservées tant que le compte et les boutiques sont actifs, ou plus longtemps lorsque cela est nécessaire au fonctionnement du service, à l’assistance ou au respect d’obligations légales. Elles ne sont partagées qu’avec les personnes et services indispensables au fonctionnement de Stokmo, à la sécurité des comptes ou au respect de la loi. Les données commerciales ne sont pas vendues à des annonceurs.</p>
          <h3>5. Vos demandes et vos droits</h3>
          <p>Toute personne concernée, y compris un employé ou un client dont les données ont été saisies dans une boutique, peut demander l’accès à ses données, leur rectification ou leur suppression et faire valoir les autres droits prévus par la législation applicable. Le gérant peut également demander l’accès aux données de son espace. Contactez Stokmo à <a href="mailto:contact.stokmo@gmail.com">contact.stokmo@gmail.com</a>. Une vérification de l’identité et, selon la demande, de l’autorisation du gérant peut être nécessaire.</p>
          <p>La suppression d’un compte peut entraîner la suppression des données de boutiques associées, sous réserve des obligations légales de conservation et des sauvegardes techniques temporaires.</p>`
      }
    };
    let activeLegalDialog=null;
    function openLegalDocument(key){
      const documentInfo=legalDocuments[key];
      if(!documentInfo)return;
      const returnFocus=document.activeElement;
      const dialog=document.createElement("dialog");
      dialog.className="legal-dialog";
      dialog.setAttribute("aria-labelledby","legal-dialog-title");
      dialog.innerHTML=`<header class="legal-dialog-head"><div><p class="legal-eyebrow">STOKMO · INFORMATIONS</p><h2 id="legal-dialog-title">${documentInfo.title}</h2><p class="legal-updated">${documentInfo.updated}</p></div><button class="legal-dialog-close" type="button" aria-label="Fermer" autofocus>×</button></header><article class="legal-document-content">${documentInfo.content}</article>`;
      dialog.querySelector(".legal-dialog-close").onclick=()=>dialog.close();
      dialog.addEventListener("click",event=>{if(event.target===dialog)dialog.close()});
      dialog.addEventListener("close",()=>{
        dialog.remove();
        if(activeLegalDialog===dialog)activeLegalDialog=null;
        if(returnFocus?.isConnected)returnFocus.focus();
      });
      if(activeLegalDialog?.open)activeLegalDialog.close();
      activeLegalDialog=dialog;
      document.body.appendChild(dialog);
      dialog.showModal();
    }
    function startCloudLoading(action){
      if(cloudLoadingTimer)window.clearTimeout(cloudLoadingTimer);
      document.querySelectorAll(".cloud-timeout-banner").forEach(banner=>banner.remove());
      cloudLoading=true;cloudAction=action;cloudTimedOut=false;cloudTimeoutAction="";
      cloudLoadingTimer=window.setTimeout(()=>{
        cloudLoadingTimer=null;
        if(!cloudLoading||cloudAction!==action)return;
        cloudLoading=false;cloudAction="";cloudTimedOut=true;cloudTimeoutAction=action;
        document.querySelectorAll(".cloud-loading-overlay").forEach(overlay=>overlay.remove());
        cloudNotice="L’opération prend plus de temps que prévu. Vérifiez votre connexion, puis réessayez.";
        cloudNoticeType="error";
        if(action==="restore")cloudSessionChecked=true;
        if(screen==="app"){
          const root=document.getElementById("app");
          root.insertAdjacentHTML("afterbegin",cloudTimeoutBanner());
          const retryButton=document.getElementById("cloud-timeout-retry");
          if(retryButton)retryButton.onclick=retryCloudState;
        }else render();
      },CLOUD_WATCHDOG_MS);
    }
    function finishCloudLoading(succeeded=false){
      if(cloudLoadingTimer)window.clearTimeout(cloudLoadingTimer);
      cloudLoadingTimer=null;cloudLoading=false;cloudAction="";
      document.querySelectorAll(".cloud-loading-overlay").forEach(overlay=>overlay.remove());
      if(succeeded){
        cloudTimedOut=false;cloudTimeoutAction="";
        document.querySelectorAll(".cloud-timeout-banner").forEach(banner=>banner.remove());
      }
    }
    async function runCloudAction(action,button,label,request){
      const previousLabel=button?.innerHTML;
      startCloudLoading(action);
      if(screen==="app"){
        const root=document.getElementById("app");
        root.insertAdjacentHTML("beforeend",`<div class="cloud-loading-overlay"><section class="cloud-loading" role="status" aria-live="polite"><div class="cloud-loading-brand"><span class="brand-mark">S.</span><strong>Stokmo</strong></div><span class="cloud-spinner" aria-hidden="true"></span><p>${escapeHtml(label)}</p></section></div>`);
      }else render();
      if(button){button.disabled=true;button.innerHTML=loadingButtonLabel(label)}
      try{
        const result=await request();
        finishCloudLoading(true);
        return result;
      }catch(error){
        finishCloudLoading(false);
        throw error;
      }finally{
        if(button?.isConnected){button.disabled=false;button.innerHTML=previousLabel}
        if(cloudRealtimeRefreshPending&&cloudActiveShop){
          cloudRealtimeRefreshPending=false;
          queueCloudWorkspaceRefresh(cloudActiveShop.id);
        }
      }
    }
    function retryCloudState(){
      const action=cloudTimeoutAction;
      cloudTimedOut=false;cloudTimeoutAction="";cloudNotice="";
      if(screen==="cloud"){
        if(["createShop","import"].includes(action))cloudViewMode="shops";
        cloudSessionChecked=false;render();
      }else if(cloudActiveShop){
        document.querySelectorAll(".modal-backdrop").forEach(modal=>modal.remove());
        openCloudShop(cloudActiveShop.id,view);
      }
    }
    function cloudTimeoutBanner(){
      return cloudTimedOut?'<div class="cloud-timeout-banner" role="alert"><span>L’opération prend plus de temps que prévu. Vérifiez votre connexion, puis réessayez.</span><button class="btn btn-sm" id="cloud-timeout-retry" type="button">Réessayer</button></div>':"";
    }
    function subscriptionPlanOption(plan,selected,groupName,disabled=false){
      const features=Array.isArray(plan.features)?plan.features:[];
      return `<label class="subscription-plan-option"><input type="radio" name="${groupName}" value="${escapeHtml(plan.code)}" ${selected===plan.code?"checked":""} ${disabled?"disabled":""}><span class="subscription-plan-content"><strong>${escapeHtml(plan.name)}</strong><b>${xofMoney(plan.monthly_price_fcfa)} <small>/ mois</small></b><ul>${features.map(feature=>`<li>${escapeHtml(feature)}</li>`).join("")}</ul></span></label>`;
    }
    function userFacingMessage(message,fallback="Une erreur est survenue. Réessayez dans quelques instants."){
      const text=String(message||"");
      if(text==="Votre mot de passe a bien été mis à jour.")return text;
      if(text==="Impossible de charger votre espace après la mise à jour. Actualisez la page pour réessayer.")return text;
      if(/STOKMO_SUBSCRIPTION_EXPIRED/i.test(text))return "Votre formule a expiré. Vos données restent consultables, mais les modifications sont suspendues. Réactivez-la pour reprendre.";
      if(/STOKMO_RENEWAL_TOO_EARLY/i.test(text))return "Votre formule reste active. Le renouvellement sera disponible dans ses 7 derniers jours.";
      if(/STOKMO_PAYMENT_REVIEW_REQUIRED/i.test(text))return "Un paiement est en cours de vérification. N’effectuez pas un autre paiement avant le retour de l’assistance Stokmo.";
      if(/STOKMO_QUOTA_SHOPS_EXCEEDED/i.test(text))return "La limite de boutiques de votre formule est atteinte. Choisissez une formule supérieure pour continuer.";
      if(/STOKMO_QUOTA_STAFF_EXCEEDED/i.test(text))return "La limite de codes employés de cette boutique est atteinte pour votre formule.";
      if(/STOKMO_SHOP_LOCKED_DOWNGRADE/i.test(text))return "Cette boutique est hors quota après le changement de formule. Elle reste consultable en lecture seule.";
      if(/anonymous sign.?ins? (?:are )?disabled|anonymous_provider_disabled/i.test(text))return "L’accès employé n’est pas encore activé. Contactez le responsable de l’application.";
      if(/error sending confirmation email|confirmation email.*(?:send|delivery)|failed to send.*email/i.test(text))return "L’e-mail de confirmation n’a pas pu être envoyé. Réessayez plus tard ou contactez l’assistance Stokmo.";
      if(/invalid login credentials/i.test(text))return "Adresse e-mail ou mot de passe incorrect.";
      if(/email not confirmed/i.test(text))return "Confirmez votre adresse e-mail avant de vous connecter.";
      if(/user already registered/i.test(text))return "Un compte utilise déjà cette adresse e-mail. Connectez-vous plutôt.";
      if(/password.*uppercase|uppercase.*password/i.test(text))return "Le mot de passe doit contenir au moins une majuscule.";
      if(/password.*(?:special|symbol)|(?:special|symbol).*password/i.test(text))return "Le mot de passe doit contenir au moins un caractère spécial, par exemple ! ou #.";
      if(/weak password|password.*at least/i.test(text))return "Le mot de passe doit contenir au moins 8 caractères, une majuscule et un caractère spécial.";
      if(/too many requests|rate limit/i.test(text))return "Trop de tentatives. Patientez quelques instants, puis réessayez.";
      return fallback;
    }
    function pendingBillingPayment(){
      const now=Date.now();
      return cloudPayments.find(payment=>payment.provider==="geniuspay"&&payment.status==="pending"&&now-new Date(payment.created_at).getTime()<15*60*1000)||null;
    }
    function billingPaymentStatus(payment){
      if(payment.manual_review_required)return "review";
      if(payment.status==="pending"&&Date.now()-new Date(payment.created_at).getTime()>=15*60*1000)return "cancelled";
      return payment.status;
    }
    function billingPaymentStatusLabel(status){
      return ({
        paid:"Confirmé",
        pending:"En attente de confirmation",
        review:"Vérification requise",
        cancelled:"Annulé",
        failed:"Échec du paiement",
        expired:"Délai expiré"
      })[status]||"Statut indisponible";
    }
    function billingRenewalBlocked(){
      const status=cloudSubscription?.status;
      const days=Math.max(0,Number(cloudSubscription?.days_remaining)||0);
      return (status==="active"||status==="trialing")&&days>7;
    }
    function billingRenewalMessage(){
      const trial=cloudSubscription?.status==="trialing";
      const end=trial?cloudSubscription?.trial_ends_at:cloudSubscription?.current_period_ends_at;
      const label=trial?"Votre essai gratuit":"Votre formule "+subscriptionPlanName();
      return `${label} reste valable jusqu’au ${dateLabel(end)}. Vous pourrez choisir ou renouveler une formule dans les 7 derniers jours.`;
    }
    function subscriptionPlanName(){
      return cloudSubscription?.plan_name||cloudSubscriptionPlans.find(plan=>plan.code===cloudSubscription?.plan_code)?.name||"Stokmo";
    }
    function shopIsLockedByQuota(shop){
      if(!shop||shop.role!=="owner"||!Number.isInteger(cloudSubscription?.max_shops))return !!shop?.isLockedByQuota;
      const ownerShops=cloudShops.filter(item=>item.role==="owner").slice().sort((left,right)=>
        String(left.created_at).localeCompare(String(right.created_at))||String(left.id).localeCompare(String(right.id))
      );
      return ownerShops.findIndex(item=>item.id===shop.id)>=cloudSubscription.max_shops;
    }
    function currentCloudShopReadOnly(){
      if(!cloudActiveShop)return false;
      const current=cloudSubscription?.status==="active"||cloudSubscription?.status==="trialing";
      return !current||shopIsLockedByQuota(cloudActiveShop);
    }
    function subscriptionStatusBadge(){
      const pending=pendingBillingPayment();
      if(pending&&!billingRenewalBlocked())return "Paiement en attente";
      if(cloudSubscription?.status==="trialing"){
        const days=Math.max(0,Number(cloudSubscription.days_remaining)||0);
        return `Essai gratuit · ${days} ${days===1?"jour restant":"jours restants"}`;
      }
      if(cloudSubscription?.status==="active")return `Formule ${subscriptionPlanName()} active`;
      if(cloudSubscription?.status==="expired")return "Formule expirée";
      return "";
    }
    function subscriptionStatusCopy(){
      const pending=pendingBillingPayment();
      if(pending&&!billingRenewalBlocked())return "Le paiement est en attente de confirmation. Votre formule sera activée dès que le paiement sera confirmé.";
      if(!cloudSubscription)return "Votre essai gratuit de 30 jours débutera à la création de votre première boutique.";
      if(cloudSubscription.status==="trialing"){
        const end=cloudSubscription.trial_ends_at;
        const days=Math.max(0,Number(cloudSubscription.days_remaining)||0);
        return `Essai gratuit en cours. Il vous reste ${days} ${days===1?"jour":"jours"}, jusqu’au ${dateLabel(end)}.`;
      }
      if(cloudSubscription.status==="active"){
        const end=cloudSubscription.current_period_ends_at;
        const days=Math.max(0,Number(cloudSubscription.days_remaining)||0);
        return `Paiement confirmé. Votre formule ${subscriptionPlanName()} est active jusqu’au ${dateLabel(end)}. Il vous reste ${days} ${days===1?"jour":"jours"}.`;
      }
      if(cloudSubscription.status==="expired"){
        const end=cloudSubscription.trial_ends_at||cloudSubscription.current_period_ends_at;
        return `Votre formule a expiré le ${dateLabel(end)}. Vos données restent consultables, mais les nouvelles ventes et modifications sont suspendues.`;
      }
      return "Choisissez une formule et procédez au paiement en XOF. Votre formule sera activée après confirmation.";
    }
    function subscriptionLifecycleBanner(){
      if(!cloudActiveShop)return "";
      if(!cloudSubscription){
        const action=isOwner()?'<button class="btn btn-primary btn-sm" id="subscription-banner-manage" type="button">Actualiser la formule</button>':"";
        return `<aside class="subscription-readonly-banner" role="alert"><div><strong>Formule non vérifiée</strong><span>Les modifications sont temporairement suspendues jusqu’à la vérification de votre formule. Réessayez ou contactez le gérant.</span></div>${action}</aside>`;
      }
      const owner=isOwner(),plan=subscriptionPlanName();
      const end=cloudSubscription.status==="trialing"
        ?cloudSubscription.trial_ends_at
        :cloudSubscription.current_period_ends_at;
      const days=Math.max(0,Number(cloudSubscription.days_remaining)||0);
      if(cloudSubscription.status==="expired"){
        const date=end?dateLabel(end):"";
        const action=owner?'<button class="btn btn-primary btn-sm" id="subscription-banner-manage" type="button">Réactiver ma formule</button>':"";
        return `<aside class="subscription-readonly-banner" role="alert"><div><strong>Formule expirée</strong><span>Votre formule a expiré le ${escapeHtml(date)}. Vos données restent consultables, mais les nouvelles ventes et modifications sont suspendues.</span></div>${action}</aside>`;
      }
      if(shopIsLockedByQuota(cloudActiveShop)){
        const action=owner?'<button class="btn btn-primary btn-sm" id="subscription-banner-manage" type="button">Choisir une formule supérieure</button>':"";
        return `<aside class="subscription-readonly-banner is-locked" role="alert"><div><strong>Boutique verrouillée (hors quota)</strong><span>Cette boutique dépasse la limite de votre formule après le déclassement. Elle reste consultable en lecture seule.</span></div>${action}</aside>`;
      }
      if(!end||!["trialing","active"].includes(cloudSubscription.status))return "";
      const expiry=new Date(end);
      const date=dateLabel(expiry);
      const time=expiry.toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"});
      const action=owner?`<button class="btn btn-primary btn-sm" id="subscription-banner-manage" type="button">${days<=1?"Payer maintenant":"Renouveler maintenant"}</button>`:"";
      if(days<=1){
        const when=expiry.toDateString()===new Date().toDateString()?"aujourd’hui":date;
        return `<aside class="subscription-expiry-banner is-urgent" role="alert"><div><strong>Votre formule arrive à échéance</strong><span>Votre formule expire ${when} à ${time}. Sans renouvellement, l’ajout de ventes et de produits sera suspendu.</span></div>${action}</aside>`;
      }
      if(days<=7){
        return `<aside class="subscription-expiry-banner" role="status"><div><strong>Échéance dans ${days} jours</strong><span>Votre formule ${escapeHtml(plan)} expire le ${escapeHtml(date)} (dans ${days} jours). Renouvelez maintenant pour éviter toute interruption de caisse.</span></div>${action}</aside>`;
      }
      if(view==="dashboard"&&cloudSubscriptionNotifications.length){
        const notification=cloudSubscriptionNotifications[0];
        return `<aside class="subscription-inapp-notice" role="status"><div><strong>${escapeHtml(notification.title)}</strong><span>${escapeHtml(notification.message)}</span></div>${action}</aside>`;
      }
      return "";
    }
    function disableReadOnlyActions(root){
      if(!currentCloudShopReadOnly())return;
      const selectors=[
        "[data-action]","[data-goto='pos']","[data-add]","[data-edit-product]",
        "[data-toggle-product-active]","#checkout","#open-register","#close-register",
        "#open-cash-from-pos","#cloud-employee-access-form button",
        "[data-revoke-employee-access]","[data-reset-employee-access] button"
      ];
      root.querySelectorAll(selectors.join(",")).forEach(element=>{
        element.disabled=true;
        element.title="Réactivez votre formule pour effectuer cette modification.";
      });
      root.querySelectorAll([
        "#discount","#payment","#customer","#received","#new-customer-name",
        "#new-customer-phone","#opening-fund","#counted",
        "#cloud-employee-access-form input","[data-reset-employee-access] input"
      ].join(",")).forEach(element=>{element.disabled=true});
    }
    function cleanPublicCopy(markup){
      const replacements=[
        [">—<",">Non renseigné<"],
        ["MTN MoMo et Moov Money","Ventes en temps réel"],
        ["Reçus à partager sur WhatsApp","Montant de caisse suivi"],
        ["Essayer la démo","Se connecter"],
        ["<article class=\"landing-feature\">","<article class=\"landing-feature\" role=\"button\" tabindex=\"0\" aria-pressed=\"false\">"],
        ["<p>Ajoutez les articles, appliquez une remise, choisissez le moyen de paiement. Le reçu s’imprime ou part sur WhatsApp.</p>","<p>Choisissez les articles, le paiement et la remise. Le reçu est prêt à partager.</p><div class=\"feature-outcome feature-outcome-success\">Ticket #014 · MTN MoMo</div>"],
        ["<p>Voyez les quantités restantes et repérez les références à recommander avant la rupture.</p>","<p>Suivez les quantités et repérez les produits à recommander avant la rupture.</p><div class=\"feature-outcome feature-outcome-warning\">Stock restant : 2 unités</div>"],
        ["<p>Le fond de caisse et les ventes en espèces donnent le montant attendu. L’écart apparaît au moment de la clôture.</p>","<p>Comparez le montant attendu avec celui compté. L’écart apparaît à la clôture.</p><div class=\"feature-outcome feature-outcome-warning\">Écart vérifié à la clôture</div>"],
        ["EXEMPLE · CHIFFRE D’AFFAIRES DU JOUR","APERÇU · CHIFFRE D’AFFAIRES DU JOUR"],
        ["Vous pouvez essayer avec un jeu de données concret, ou démarrer avec vos propres références.","Créez votre espace, ajoutez vos produits et suivez votre activité au quotidien."],
        ["Ajoutez vos produits ou regardez l’exemple","Ajoutez vos produits au catalogue"],
        ["Perruque, téléphone, tissu : le jeu de démo reprend des références familières et des montants en FCFA.","Enregistrez vos références et leurs prix de vente en FCFA."],
        ["Importer la démo locale « ","Importer les données de « "],
        ["Importer les données locales de ","Importer les données de "],
        ["DÉMO SUR CET APPAREIL","CONFIGUREZ VOTRE ESPACE"],
        ["Voyez comment ça marche.","Préparer votre espace"],
        ["Essayez la caisse avec des exemples, ou ouvrez une démo vide pour ajouter vos propres produits.","Choisissez le nom et l’activité de votre boutique."],
        ["Cette démonstration reste sur cet appareil.",""],
        ["Préparer la démo","Créer un espace"],
        ["Ces choix servent seulement à personnaliser cette démonstration.",""],
        ["Pas besoin de compte ici. Pour vous connecter et retrouver vos boutiques en ligne, utilisez « Connexion boutique » avec votre adresse e-mail et votre mot de passe.",""],
        ["Choisissez ce que vous voulez découvrir","Données de départ"],
        ["Tester avec des exemples","Avec des données préremplies"],
        ["Des données fictives, pour essayer les écrans avant de commencer.",""],
        ["8 produits (dont Perruque Brésilienne et iPhone 13), 7 ventes, 2 clients et une caisse ouverte avec 20 000 FCFA.",""],
        ["Ouvrir une démo vide","Commencer à vide"],
        ["Aucune donnée fictive. Vous verrez un tableau de bord vide.",""],
        ["Ajoutez vos produits au catalogue, puis passez une vente pour voir les chiffres apparaître.",""],
        ["Ouvrir la démo","Créer l’espace"],
      ];
      return replacements.reduce((html,[from,to])=>html.split(from).join(to),markup);
    }
    function loadingButtonLabel(label){return `<span class="button-spinner" aria-hidden="true"></span><span>${label}</span>`}
    function load(){
      const empty={shops:[],users:[],products:[],sales:[],customers:[],suppliers:[],cash_registers:[]};
      try{
        const stored=JSON.parse(localStorage.getItem(KEY));
        if(!stored)return empty;
        const shops=(stored.shops||[]).filter(item=>!item.role&&!item.created_at),localShopIds=new Set(shops.map(item=>item.id));
        return{
          ...empty,...stored,shops,
          users:(stored.users||[]).filter(item=>localShopIds.has(item.shopId)),
          products:(stored.products||[]).filter(item=>localShopIds.has(item.shopId)),
          sales:(stored.sales||[]).filter(item=>localShopIds.has(item.shopId)),
          customers:(stored.customers||[]).filter(item=>localShopIds.has(item.shopId)),
          suppliers:(stored.suppliers||[]).filter(item=>localShopIds.has(item.shopId)),
          purchases:(stored.purchases||[]).filter(item=>localShopIds.has(item.shopId)),
          cash_registers:(stored.cash_registers||[]).filter(item=>localShopIds.has(item.shopId)),
          currentShopId:localShopIds.has(stored.currentShopId)?stored.currentShopId:null
        };
      }catch{return empty}
    }
    function save(){
      const onlineIds=new Set([...cloudShops.map(s=>s.id),cloudActiveShop?.id].filter(Boolean));
      const localShops=db.shops.filter(s=>!onlineIds.has(s.id)),localShopIds=new Set(localShops.map(s=>s.id));
      const localDb={
        ...db,
        shops:localShops,
        currentShopId:localShopIds.has(db.currentShopId)?db.currentShopId:(localShops[0]?.id||null),
        users:(db.users||[]).filter(item=>localShopIds.has(item.shopId)),
        products:db.products.filter(item=>localShopIds.has(item.shopId)),
        sales:db.sales.filter(item=>localShopIds.has(item.shopId)),
        customers:db.customers.filter(item=>localShopIds.has(item.shopId)),
        suppliers:db.suppliers.filter(item=>localShopIds.has(item.shopId)),
        purchases:(db.purchases||[]).filter(item=>localShopIds.has(item.shopId)),
        cash_registers:db.cash_registers.filter(item=>localShopIds.has(item.shopId))
      };
      try{localStorage.setItem(KEY,JSON.stringify(localDb))}
      catch{toast("Enregistrement impossible. Vérifiez l’espace disponible.")}
    }
    function loadTabState(){
      try{
        const state=JSON.parse(sessionStorage.getItem(TAB_STATE_KEY)||"null");
        const screens=["landing","onboarding","app","cloud"];
        const views=["dashboard","pos","products","purchases","cash","reports","team"];
        return{
          screen:screens.includes(state?.screen)?state.screen:"landing",
          view:views.includes(state?.view)?state.view:"dashboard",
          cloudLoginMode:["owner","employee"].includes(state?.cloudLoginMode)?state.cloudLoginMode:"owner",
          cloudAuthMode:["login","signup"].includes(state?.cloudAuthMode)?state.cloudAuthMode:"login",
          cloudViewMode:["auth","shops","create"].includes(state?.cloudViewMode)?state.cloudViewMode:"auth",
          cloudShopId:typeof state?.cloudShopId==="string"?state.cloudShopId:null,
        };
      }catch{return{screen:"landing",view:"dashboard",cloudLoginMode:"owner",cloudAuthMode:"login",cloudViewMode:"auth",cloudShopId:null}}
    }
    function saveTabState(){
      try{sessionStorage.setItem(TAB_STATE_KEY,JSON.stringify({screen,view,cloudLoginMode,cloudAuthMode,cloudViewMode,cloudShopId:cloudActiveShop?.id||pendingCloudShopId||null}))}
      catch{}
    }
    async function loadAllPages(queryFactory,label){
      const pageSize=500,rows=[];
      for(let offset=0;;offset+=pageSize){
        const {data,error}=await queryFactory().range(offset,offset+pageSize-1);
        if(error)throw new Error(`Lecture ${label} impossible : ${error.message}`);
        const page=data||[];
        rows.push(...page);
        if(page.length<pageSize)return rows;
      }
    }
    const shop = () => cloudActiveShop || (db.currentShopId === null && db.shops.length ? null : db.shops.find(s=>s.id===db.currentShopId) || db.shops[0] || null);
    const localShopForImport = () => {
      const localShops=db.shops.filter(local=>!cloudShops.some(online=>online.id===local.id));
      return localShops.find(local=>local.id===lastLocalShopId)
        || localShops.find(local=>local.id===db.currentShopId)
        || localShops[0]
        || null;
    };
    function localShopSnapshot(shopId){
      const localProducts=db.products.filter(product=>product.shopId===shopId&&product.active!==false);
      return{
        products:localProducts.map(product=>({code:product.code,name:product.name,category:product.category,price:product.price,cost:product.cost,stock:product.stock,threshold:product.threshold})),
        customers:db.customers.filter(customer=>customer.shopId===shopId).map(customer=>({name:customer.name,phone:customer.phone||""})),
        suppliers:db.suppliers.filter(supplier=>supplier.shopId===shopId).map(supplier=>({name:supplier.name,phone:supplier.phone||""})),
        sales:db.sales.filter(sale=>sale.shopId===shopId).map(sale=>({number:sale.number,customerId:sale.customerId,customerName:sale.customerName,customerPhone:db.customers.find(customer=>customer.id===sale.customerId)?.phone||"",payment:sale.payment,subtotal:sale.subtotal,discount:sale.discount,total:sale.total,received:sale.received,change:sale.change,date:sale.date,seller:sale.seller,items:sale.items.map(item=>({code:item.code,name:item.name,qty:item.qty,price:item.price,cost:item.cost}))})),
        purchases:(db.purchases||[]).filter(purchase=>purchase.shopId===shopId).map(purchase=>{
          const product=localProducts.find(item=>item.id===purchase.productId);
          return{supplierName:purchase.supplierName,code:product?.code||"",productName:purchase.productName,qty:purchase.qty,cost:purchase.cost,date:purchase.date};
        }),
        cash_registers:db.cash_registers.filter(register=>register.shopId===shopId).map(register=>({status:register.status,opening:register.opening,openedAt:register.openedAt,closedAt:register.closedAt,counted:register.counted,gap:register.gap}))
      };
    }
    const user = () => cloudActiveShop?{name:cloudEmployeeUsername||cloudUser?.email||"Équipe",role:cloudActiveRole}:db.users.find(u=>u.shopId===shop()?.id) || {name:"Patron",role:"owner"};
    const isOwner = () => cloudActiveShop?cloudActiveRole==="owner":user().role === "owner";
    const allProducts = () => db.products.filter(p=>p.shopId===shop()?.id);
    const products = () => allProducts().filter(p=>p.active!==false);
    const sales = () => db.sales.filter(s=>s.shopId===shop()?.id);
    const customers = () => db.customers.filter(c=>c.shopId===shop()?.id);
    const registers = () => db.cash_registers.filter(r=>r.shopId===shop()?.id);
    const statusOf = p => p.stock <= 0 ? "Rupture" : p.stock <= p.threshold ? "Stock bas" : "En stock";
    const statusBadge = p => `<span class="badge ${statusOf(p)==="Rupture"?"badge-red":statusOf(p)==="Stock bas"?"badge-orange":"badge-green"}">${statusOf(p)}</span>`;
    const icon = name => ({grid:'<svg viewBox="0 0 24 24"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg>',cart:'<svg viewBox="0 0 24 24"><circle cx="9" cy="20" r="1"/><circle cx="19" cy="20" r="1"/><path d="M2 3h2l2.4 12.2a2 2 0 0 0 2 1.6h9.8a2 2 0 0 0 1.9-1.4L22 8H5"/></svg>',box:'<svg viewBox="0 0 24 24"><path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="M3 8v9l9 5 9-5V8M12 13v9"/></svg>',truck:'<svg viewBox="0 0 24 24"><path d="M3 6h12v12H3zM15 10h4l3 3v5h-7z"/><circle cx="7.5" cy="19" r="1.5"/><circle cx="18.5" cy="19" r="1.5"/></svg>',cash:'<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="12" cy="12" r="3"/><path d="M7 9h.01M17 15h.01"/></svg>',chart:'<svg viewBox="0 0 24 24"><path d="M4 19V5M4 19h17"/><path d="m7 15 4-4 3 2 6-7"/></svg>',users:'<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"/><path d="M3 20v-1a6 6 0 0 1 12 0v1M16 5.2a3 3 0 0 1 0 5.6M18 14a5 5 0 0 1 3 5v1"/></svg>'})[name];
    function seed(shopName, sector, ownerName, demo){
      const id=uid("shop"), s={id,name:shopName.trim(),sector,owner:ownerName.trim(),createdAt:new Date().toISOString()};
      db.shops.push(s);db.currentShopId=id;db.users.push({id:uid("user"),shopId:id,name:s.owner,role:"owner"});
      if(demo){
        const samples=[
          ["PER-001","Perruque Brésilienne 26 pouces","Cosmétiques & mèches",45000,68000,8,3],
          ["TEL-045","iPhone 13 Pro Max 256Go","Téléphonie",525000,650000,4,2],
          ["TEX-012","Tissu Wax Hollandais","Prêt-à-porter",6500,10000,18,5],
          ["PAR-008","Parfum Oud Royal","Cosmétiques & mèches",12000,20000,2,4],
          ["COS-014","Crème Karité & Coco","Cosmétiques & mèches",2500,4500,14,5],
          ["ACC-022","Boucles dorées artisanales","Accessoires",3500,7000,0,3],
          ["TEL-031","Écouteurs Bluetooth","Téléphonie",9000,15000,6,3],
          ["TEX-019","Pagne imprimé 3 yards","Prêt-à-porter",8500,12500,12,4]
        ];
        for(const [code,name,category,cost,price,stock,threshold] of samples)db.products.push({id:uid("prd"),shopId:id,code,name,category,cost,price,stock,threshold});
        const buyer1={id:uid("cus"),shopId:id,name:"Aminata Soglo",phone:"22997123456",createdAt:new Date().toISOString()};
        const buyer2={id:uid("cus"),shopId:id,name:"Mireille Ahouandjinou",phone:"22996112233",createdAt:new Date().toISOString()};
        db.customers.push(buyer1,buyer2);
        const pastDays=[6,5,4,3,2,1,0];
        pastDays.forEach((ago,index)=>{
          const date=new Date();date.setDate(date.getDate()-ago);date.setHours(9+index,15,0,0);
          const p=db.products[(index+1)%5],qty=index%2+1;
          db.sales.push({id:uid("sale"),shopId:id,number:`REC-${date.getFullYear()}-${String(index+1).padStart(3,"0")}`,items:[{productId:p.id,code:p.code,name:p.name,qty,price:p.price,cost:p.cost}],subtotal:p.price*qty,discount:0,total:p.price*qty,payment:["Espèces / Cash","MTN MoMo","Moov Money"][index%3],received:p.price*qty,change:0,customerId:index%2?buyer1.id:buyer2.id,customerName:index%2?buyer1.name:buyer2.name,date:date.toISOString(),seller:s.owner});
        });
        db.suppliers.push({id:uid("sup"),shopId:id,name:"Marché Dantokpa - dépôt 12",phone:"22997000000"});
        const now=todayISO();db.cash_registers.push({id:uid("reg"),shopId:id,date:now,opening:20000,status:"open",openedAt:new Date().toISOString(),closing:null,counted:null});
      }
      save();return s;
    }
    function bindLandingChartMotion(root){
      if(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches)return;
      const path=root.querySelector(".window-chart path"),point=root.querySelector(".window-chart circle");
      if(!path||!point)return;
      const svgNamespace="http://www.w3.org/2000/svg";
      const paths=[
        "M4 87 C32 82 34 75 64 77 S106 92 130 70 S168 62 192 69 S227 47 248 56 S279 34 300 41 S335 26 356 19",
        "M4 70 C32 65 34 58 64 60 S106 76 130 52 S168 43 192 50 S227 29 248 37 S279 16 300 23 S335 10 356 5",
        "M4 87 C32 82 34 75 64 77 S106 92 130 70 S168 62 192 69 S227 47 248 56 S279 34 300 41 S335 26 356 19"
      ];
      const configureMotion=element=>{
        element.setAttribute("dur","20s");
        element.setAttribute("begin","1.2s");
        element.setAttribute("repeatCount","indefinite");
        element.setAttribute("keyTimes","0;0.5;1");
        element.setAttribute("keySplines","0.42 0 0.58 1;0.42 0 0.58 1");
        element.setAttribute("calcMode","spline");
      };
      path.setAttribute("d",paths[0]);
      point.setAttribute("cy","19");
      const pathMotion=document.createElementNS(svgNamespace,"animate");
      pathMotion.setAttribute("attributeName","d");
      pathMotion.setAttribute("values",paths.join(";"));
      configureMotion(pathMotion);
      path.appendChild(pathMotion);
      const pointMotion=document.createElementNS(svgNamespace,"animate");
      pointMotion.setAttribute("attributeName","cy");
      pointMotion.setAttribute("values","19;5;19");
      configureMotion(pointMotion);
      point.appendChild(pointMotion);
    }
    function bindLandingFeatures(root){
      const cards=Array.from(root.querySelectorAll(".landing-feature"));
      if(!cards.length)return;
      const selectCard=selected=>{
        cards.forEach(card=>{
          const active=card===selected;
          card.classList.toggle("is-active",active);
          card.setAttribute("aria-pressed",String(active));
        });
      };
      cards.forEach(card=>{
        card.addEventListener("click",()=>selectCard(card));
        card.addEventListener("keydown",event=>{
          if(event.key!=="Enter"&&event.key!==" ")return;
          event.preventDefault();
          card.click();
        });
      });
      const showCards=()=>cards.forEach(card=>card.classList.add("is-visible"));
      if(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches||!("IntersectionObserver" in window)){
        showCards();
        return;
      }
      const featureGrid=root.querySelector(".landing-features");
      if(!featureGrid){showCards();return}
      const observer=new IntersectionObserver(entries=>{
        if(!entries.some(entry=>entry.isIntersecting))return;
        observer.disconnect();
        cards.forEach((card,index)=>window.setTimeout(()=>card.classList.add("is-visible"),index*90));
      },{threshold:.2});
      observer.observe(featureGrid);
    }
    function bindLandingAudience(root){
      const cards=Array.from(root.querySelectorAll(".audience-card"));
      if(!cards.length)return;
      const showCards=()=>cards.forEach(card=>card.classList.add("is-visible"));
      if(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches||!("IntersectionObserver" in window)){
        showCards();
        return;
      }
      const grid=root.querySelector(".audience-grid");
      if(!grid){showCards();return}
      const observer=new IntersectionObserver(entries=>{
        if(!entries.some(entry=>entry.isIntersecting))return;
        observer.disconnect();
        cards.forEach((card,index)=>window.setTimeout(()=>card.classList.add("is-visible"),index*90));
      },{threshold:.15});
      observer.observe(grid);
    }
    function bindLandingFlow(root){
      const rows=Array.from(root.querySelectorAll(".flow-row"));
      if(!rows.length)return;
      const showRows=()=>rows.forEach(row=>row.classList.add("is-visible"));
      if(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches||!("IntersectionObserver" in window)){
        showRows();
        return;
      }
      const flowList=root.querySelector(".flow-list");
      if(!flowList){showRows();return}
      const observer=new IntersectionObserver(entries=>{
        if(!entries.some(entry=>entry.isIntersecting))return;
        observer.disconnect();
        rows.forEach((row,index)=>window.setTimeout(()=>row.classList.add("is-visible"),index*80));
      },{threshold:.15});
      observer.observe(flowList);
    }
    function bindLandingFooter(root){
      const columns=Array.from(root.querySelectorAll(".footer-columns > *"));
      if(!columns.length)return;
      const showColumns=()=>columns.forEach(column=>column.classList.add("is-visible"));
      if(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches||!("IntersectionObserver" in window)){
        showColumns();
        return;
      }
      const footerColumns=root.querySelector(".footer-columns");
      if(!footerColumns){showColumns();return}
      const observer=new IntersectionObserver(entries=>{
        if(!entries.some(entry=>entry.isIntersecting))return;
        observer.disconnect();
        columns.forEach((column,index)=>window.setTimeout(()=>column.classList.add("is-visible"),index*90));
      },{rootMargin:"0px 0px 120px 0px",threshold:.1});
      observer.observe(footerColumns);
    }
    function bindLandingFaq(root){
      const faq=root.querySelector(".landing-faq");
      if(!faq)return;
      const items=Array.from(faq.querySelectorAll(".faq-item"));
      items.forEach(item=>{
        const button=item.querySelector(".faq-question");
        button.addEventListener("click",()=>{
          const shouldOpen=button.getAttribute("aria-expanded")!=="true";
          items.forEach(other=>{
            const otherButton=other.querySelector(".faq-question");
            const isOpen=other===item&&shouldOpen;
            other.classList.toggle("is-open",isOpen);
            otherButton.setAttribute("aria-expanded",String(isOpen));
            other.querySelector(".faq-answer").setAttribute("aria-hidden",String(!isOpen));
          });
        });
      });
    }
    function bindLandingNavigation(root){
      const header=root.querySelector(".landing-header");
      const toggle=root.querySelector(".landing-menu-toggle");
      const nav=root.querySelector(".landing-nav");
      if(!header||!toggle||!nav)return;
      const setOpen=open=>{
        header.classList.toggle("is-menu-open",open);
        toggle.setAttribute("aria-expanded",String(open));
        toggle.setAttribute("aria-label",open?"Fermer le menu":"Ouvrir le menu");
      };
      toggle.addEventListener("click",()=>setOpen(toggle.getAttribute("aria-expanded")!=="true"));
      nav.addEventListener("click",event=>{
        if(event.target.closest("a"))setOpen(false);
      });
      header.addEventListener("keydown",event=>{
        if(event.key==="Escape"&&toggle.getAttribute("aria-expanded")==="true"){
          setOpen(false);
          toggle.focus();
        }
      });
    }
    function renderLanding(root){
      root.innerHTML=cleanPublicCopy(landingPage());
      root.querySelector(".landing-nav .btn").insertAdjacentHTML("beforebegin",'<a href="#pour-qui">Pour qui ?</a><a href="#gratuit">Offres</a><a href="#faq">FAQ</a>');
      root.querySelector(".landing-actions").insertAdjacentHTML("afterbegin",'<button class="btn" data-start="demo">Essayer la démo</button>');
      const landingHeader=root.querySelector(".landing-header");
      const landingHeaderInner=document.createElement("div");
      landingHeaderInner.className="landing-header-inner landing-wrap";
      while(landingHeader.firstChild)landingHeaderInner.append(landingHeader.firstChild);
      landingHeader.append(landingHeaderInner);
      const landingNav=landingHeaderInner.querySelector(".landing-nav");
      landingNav.id="landing-nav-menu";
      const menuToggle=document.createElement("button");
      menuToggle.className="landing-menu-toggle";
      menuToggle.type="button";
      menuToggle.setAttribute("aria-label","Ouvrir le menu");
      menuToggle.setAttribute("aria-controls","landing-nav-menu");
      menuToggle.setAttribute("aria-expanded","false");
      menuToggle.innerHTML="<span></span><span></span><span></span>";
      landingHeaderInner.append(menuToggle);
      const landingHeaderSpacer=document.createElement("div");
      landingHeaderSpacer.className="landing-header-spacer";
      landingHeaderSpacer.setAttribute("aria-hidden","true");
      landingHeader.after(landingHeaderSpacer);
      root.querySelector(".landing-strip").insertAdjacentHTML("afterend",landingAudience());
      root.querySelector("#usage").insertAdjacentHTML("afterend",cleanPublicCopy(pricingSection()));
      root.querySelector(".landing-footer").innerHTML=cleanPublicCopy(landingFooter());
      const footerDemo=root.querySelector('.landing-footer [data-start="demo"]');
      if(footerDemo)footerDemo.textContent="Essayer la démo";
      root.querySelector(".landing-footer .footer-columns").insertAdjacentHTML("beforeend",landingSupport());
      root.querySelector(".landing-cta").insertAdjacentHTML("beforebegin",landingFaq());
      root.querySelector(".landing-faq .faq-list").insertAdjacentHTML("afterend",landingFaqContact());
      root.querySelector(".landing-lead").textContent="Ventes, stock et caisse réunis pour les boutiques, supérettes, quincailleries et points de vente. Suivez chaque encaissement (espèces, MTN MoMo, Moov Money, crédit) et gardez le contrôle sur votre stock.";
      const flow=root.querySelector(".landing-flow");
      flow.querySelector(".landing-kicker").textContent="PRÊT EN 3 MINUTES · SANS FORMATION";
      flow.querySelector("h2").textContent="Ouvrez votre boutique. Laissez votre équipe encaisser.";
      flow.querySelector(".landing-section-head > p").textContent="Créez votre espace, ajoutez vos produits et attribuez à chaque vendeur un identifiant et un mot de passe. Aucune adresse e-mail n’est nécessaire.";
      const finalCta=root.querySelector(".landing-cta .btn");
      finalCta.dataset.start="setup";
      finalCta.innerHTML='Créer mon espace <span aria-hidden="true">→</span>';
      root.querySelector(".landing > .landing-wrap").after(root.querySelector(".landing-cta"),root.querySelector(".landing-footer"));
      const flowSteps=[
        ["01","Créez votre boutique et vos produits","Donnez un nom à votre point de vente et enregistrez vos articles avec leur prix de vente et leur stock de départ."],
        ["02","Créez un identifiant pour chaque vendeur","Générez un nom d’utilisateur et un mot de passe depuis votre espace. Votre employé se connecte uniquement à sa boutique, sans voir vos bénéfices."],
        ["03","Ouvrez la caisse et encaissez","Le matin, le vendeur saisit le fond de départ. À chaque vente (espèces, MTN MoMo, Moov Money, carte ou crédit), le stock et la caisse suivent automatiquement."],
        ["04","Clôturez le soir et vérifiez l’écart","En fin de journée, le vendeur compte le tiroir : Stokmo compare avec les ventes en espèces et affiche l’état de la journée dans votre tableau de bord."]
      ];
      flow.querySelector(".flow-list").innerHTML=flowSteps.map(([number,title,description])=>`<div class="flow-row"><div class="flow-num">${number}</div><div><h3>${title}</h3><p>${description}</p></div></div>`).join("");
      bindLandingChartMotion(root);
      bindLandingFeatures(root);
      bindLandingAudience(root);
      bindLandingFlow(root);
      bindLandingFooter(root);
      bindLandingFaq(root);
      bindLandingNavigation(root);
      bindLanding();
    }
    function render(){
      const root=document.getElementById("app");
      if(!cloudLoading&&cloudLoadingTimer){window.clearTimeout(cloudLoadingTimer);cloudLoadingTimer=null}
      document.querySelectorAll(".shop-menu").forEach(menu=>menu.remove());
      if(screen==="landing"){saveTabState();renderLanding(root);return}
      if(screen==="cloud"){saveTabState();root.innerHTML=cleanPublicCopy(cloudPage());bindCloud();return}
      if(screen==="onboarding"){
        saveTabState();root.innerHTML=onboarding();bindOnboarding();return;
      }
      if(!shop()){screen="landing";saveTabState();renderLanding(root);return}
      screen="app";saveTabState();
      root.innerHTML=cleanPublicCopy(layout());
      if(cloudTimedOut)root.insertAdjacentHTML("afterbegin",cloudTimeoutBanner());
      bindLayout();
      const target=document.getElementById("view");
      const renderers={dashboard:dashboardView,pos:posView,products:productsView,purchases:purchasesView,cash:cashView,reports:reportsView,team:teamView};
      target.innerHTML=cleanPublicCopy((renderers[view]||dashboardView)());
      const lifecycleBanner=subscriptionLifecycleBanner();
      if(lifecycleBanner){
        target.insertAdjacentHTML("afterbegin",lifecycleBanner);
        const manageButton=document.getElementById("subscription-banner-manage");
        if(manageButton)manageButton.onclick=openSubscriptionDialog;
      }
      disableReadOnlyActions(target);
      bindView();
      if(cloudLoading&&cloudAction==="openShop")root.insertAdjacentHTML("beforeend",'<div class="cloud-loading-overlay"><section class="cloud-loading" role="status" aria-live="polite"><div class="cloud-loading-brand"><span class="brand-mark">S.</span><strong>Stokmo</strong></div><span class="cloud-spinner" aria-hidden="true"></span><p>Actualisation de votre espace…</p></section></div>');
      const retryButton=document.getElementById("cloud-timeout-retry");
      if(retryButton)retryButton.onclick=retryCloudState;
    }
    function cloudPage(){
      const notice=cloudNotice?`<p class="cloud-notice ${cloudNoticeType==="success"?"cloud-notice-success":""}" role="status">${escapeHtml(cloudRecoveryMode?cloudNotice:userFacingMessage(cloudNotice))}</p>`:"";
      const retry=cloudTimedOut?'<button class="btn btn-sm cloud-retry-button" id="cloud-timeout-retry" type="button">Réessayer</button>':"";
      const resendConfirmation=cloudCanResendConfirmation?`<button class="cloud-link" id="cloud-resend-confirmation" type="button" ${cloudLoading?"disabled":""}>${cloudLoading&&cloudAction==="resendConfirmation"?"Envoi en cours…":"Renvoyer l’e-mail de confirmation"}</button>`:"";
      const authHeader=cloudUser&&!cloudRecoveryMode?"":`<header class="cloud-auth-header"><a class="landing-brand" href="#accueil" aria-label="Stokmo, accueil"><span class="brand-mark">S.</span><span><span class="landing-brand-name" style="display:block">stokmo</span><span class="landing-brand-note">La boutique, bien tenue.</span></span></a>${cloudRecoveryMode?"":`<div class="cloud-auth-header-action">${cloudLoginMode==="employee"?'<span>Vous êtes gérant ?</span><button class="cloud-inline-link" id="cloud-owner-login" type="button">Connexion patron</button>':`<span>${cloudAuthMode==="signup"?"Déjà un espace ?":"Nouveau sur Stokmo ?"}</span><button class="cloud-inline-link" id="cloud-auth-toggle" type="button">${cloudAuthMode==="signup"?"Se connecter à son espace":"Créer un espace"}</button>`}</div>`}</header>`;
      const importShop=localShopForImport();
      const loadingMessage={
        auth:cloudLoginMode==="employee"?"Vérification des accès de votre boutique…":cloudAuthMode==="signup"?"Création de votre compte…":"Vérification de vos accès…",
        restore:"Chargement de votre espace…",
        sendPasswordRecovery:"Envoi de la demande…",
        updatePassword:"Mise à jour du mot de passe…",
        createShop:"Création de votre boutique…",
        openShop:"Ouverture de votre boutique…",
        signout:"Déconnexion en cours…",
        import:"Import des données…",
        resendConfirmation:"Envoi de l’e-mail de confirmation…",
        createEmployeeAccess:"Création de l’accès employé…",
        revokeEmployeeAccess:"Révocation de l’accès employé…",
        loadAccess:"Chargement des accès employés…"
      }[cloudAction]||"Chargement de votre espace…";
      let panel="";
      if(!supabaseClient){
        panel='<p class="cloud-notice" role="status">Votre espace est momentanément indisponible. Réessayez plus tard.</p>';
      }else if(cloudRecoveryMode==="pending"){
        panel='<section class="cloud-loading" role="status" aria-live="polite"><div class="cloud-loading-brand"><span class="brand-mark">S.</span><strong>Stokmo</strong></div><span class="cloud-spinner" aria-hidden="true"></span><p>Vérification du lien de réinitialisation…</p></section>';
      }else if(cloudRecoveryMode==="request"){
        panel=`<h1>Mot de passe oublié ?</h1><p class="cloud-recovery-copy">Saisissez l’adresse e-mail associée à votre espace Stokmo. Nous vous enverrons les instructions de réinitialisation si un compte y est associé.</p><form class="cloud-form" id="cloud-recovery-request-form"><label class="field-label" for="cloud-recovery-email">Adresse e-mail</label><input class="field" id="cloud-recovery-email" name="email" type="email" required autocomplete="email" value="${escapeHtml(cloudEmail)}"><button class="btn btn-primary" type="submit" ${cloudLoading?"disabled":""}>${cloudLoading&&cloudAction==="sendPasswordRecovery"?"Envoi en cours…":"Envoyer le lien"}</button></form><button class="cloud-inline-link cloud-recovery-back" id="cloud-recovery-back" type="button">Retour à la connexion</button>`;
      }else if(cloudRecoveryMode==="update"){
        panel=`<h1>Créer un nouveau mot de passe</h1><p class="cloud-recovery-copy">Choisissez un mot de passe de 8 à 128 caractères, avec au moins une majuscule et un caractère spécial (ex. ! ou #). Aucun chiffre n’est obligatoire.</p><form class="cloud-form" id="cloud-recovery-update-form"><label class="field-label" for="cloud-recovery-password">Nouveau mot de passe</label><div class="password-field"><input class="field" id="cloud-recovery-password" name="password" type="password" minlength="8" maxlength="128" required autocomplete="new-password"><button class="password-toggle" id="cloud-recovery-password-toggle" type="button" aria-label="Afficher le nouveau mot de passe" aria-pressed="false">Afficher</button></div><label class="field-label" for="cloud-recovery-confirm">Confirmer le nouveau mot de passe</label><div class="password-field"><input class="field" id="cloud-recovery-confirm" name="confirm_password" type="password" minlength="8" maxlength="128" required autocomplete="new-password"><button class="password-toggle" id="cloud-recovery-confirm-toggle" type="button" aria-label="Afficher la confirmation du nouveau mot de passe" aria-pressed="false">Afficher</button></div><button class="btn btn-primary" type="submit" ${cloudLoading?"disabled":""}>${cloudLoading&&cloudAction==="updatePassword"?"Mise à jour…":"Enregistrer le nouveau mot de passe"}</button></form>`;
      }else if(cloudRecoveryMode==="invalid"||cloudRecoveryMode==="error"){
        const recoveryProblem=cloudRecoveryMode==="invalid"
          ?"Ce lien de réinitialisation a expiré ou n’est plus valide. Veuillez faire une nouvelle demande."
          :"Impossible de vérifier ce lien de réinitialisation. Vérifiez votre connexion ou demandez un nouveau lien.";
        panel=`<h1>${cloudRecoveryMode==="invalid"?"Lien de réinitialisation invalide":"Vérification impossible"}</h1><p class="cloud-notice" role="alert">${recoveryProblem}</p><button class="btn btn-primary cloud-recovery-resend" id="cloud-recovery-resend" type="button">Demander un nouveau lien</button>`;
      }else if(cloudLoading){
        panel=`<section class="cloud-loading" role="status" aria-live="polite"><div class="cloud-loading-brand"><span class="brand-mark">S.</span><strong>Stokmo</strong></div><span class="cloud-spinner" aria-hidden="true"></span><p>${loadingMessage}</p></section>`;
      }else if(!cloudUser){
        if(cloudLoginMode==="employee"){
          panel=`<form class="cloud-form" id="cloud-employee-auth-form">
            <label class="field-label" for="cloud-employee-username">Nom d’utilisateur</label><input class="field" id="cloud-employee-username" name="username" required minlength="3" maxlength="32" autocomplete="username" value="${escapeHtml(cloudEmployeeUsername)}">
            <label class="field-label" for="cloud-employee-password">Mot de passe</label><div class="password-field"><input class="field" id="cloud-employee-password" name="password" type="password" minlength="8" maxlength="128" required autocomplete="current-password"><button class="password-toggle" id="cloud-employee-password-toggle" type="button" aria-label="Afficher le mot de passe" aria-pressed="false">Afficher</button></div>
            <p class="cloud-password-rule">Code oublié ? Demandez au propriétaire de votre boutique de le réinitialiser depuis son espace équipe.</p>
            <button class="btn btn-primary" type="submit">Accéder à la boutique</button>
          </form>
          `;
        }else{
          panel=`<form class="cloud-form" id="cloud-auth-form">
            <label class="field-label" for="cloud-email">Adresse e-mail</label><input class="field" id="cloud-email" name="email" type="email" required autocomplete="email" value="${escapeHtml(cloudEmail)}">
            <label class="field-label" for="cloud-password">Mot de passe</label><div class="password-field"><input class="field" id="cloud-password" name="password" type="password" minlength="8" ${cloudAuthMode==="signup"?'maxlength="128"':""} required autocomplete="${cloudAuthMode==="signup"?"new-password":"current-password"}" ${cloudAuthMode==="signup"?'aria-describedby="cloud-password-rule"':""}><button class="password-toggle" id="cloud-password-toggle" type="button" aria-label="Afficher le mot de passe" aria-pressed="false">Afficher</button></div>
            ${cloudAuthMode==="login"?'<button class="cloud-inline-link cloud-forgot-password" id="cloud-forgot-password" type="button">Mot de passe oublié ?</button>':""}
            ${cloudAuthMode==="signup"?'<p class="cloud-password-rule" id="cloud-password-rule">8 à 128 caractères, au moins une majuscule et un caractère spécial (ex. ! ou #). Aucun chiffre n’est obligatoire.</p>':""}
            ${cloudAuthMode==="signup"?'<label class="field-label" for="cloud-password-confirm">Confirmer le mot de passe</label><div class="password-field"><input class="field" id="cloud-password-confirm" name="confirm_password" type="password" minlength="8" maxlength="128" required autocomplete="new-password"><button class="password-toggle" id="cloud-password-confirm-toggle" type="button" aria-label="Afficher la confirmation du mot de passe" aria-pressed="false">Afficher</button></div>':""}
            <button class="btn btn-primary" id="cloud-auth-submit" type="submit">${cloudAuthMode==="signup"?"Créer mon compte":"Se connecter"}</button>
            ${cloudAuthMode==="signup"?'<p class="cloud-legal-consent">En créant votre espace Stokmo, vous acceptez nos <a href="#conditions-utilisation" data-legal="terms">Conditions d’utilisation</a> et notre <a href="#politique-confidentialite" data-legal="privacy">Politique de confidentialité</a>. Un essai de 30 jours s’applique à votre première boutique.</p>':""}
          </form>
          <div class="cloud-employee-switch"><span>Vous travaillez dans une boutique ?</span><button class="cloud-inline-link" id="cloud-employee-mode" type="button">Accès employé</button></div>
          `;
        }
      }else{
        const cards=cloudShops.map(s=>{
          const locked=shopIsLockedByQuota(s);
          const writable=(cloudSubscription?.status==="active"||cloudSubscription?.status==="trialing")&&!locked;
          return `<article class="cloud-shop ${locked?"cloud-shop-locked":""}"><div class="cloud-shop-heading"><div><strong>${escapeHtml(s.name)}</strong><span>${escapeHtml(s.location||s.sector)}</span>${s.phone?`<span>Tél. ${escapeHtml(s.phone)}</span>`:""}</div><span class="badge ${locked?"badge-neutral":s.role==="owner"?"badge-orange":"badge-neutral"}">${locked?"Verrouillée (hors quota)":s.role==="owner"?"Patron":"Employé"}</span></div><button class="btn btn-primary btn-sm cloud-open-shop" data-open-cloud-shop="${s.id}" type="button">${locked?"Ouvrir en lecture seule":"Ouvrir l’espace"} <span aria-hidden="true">→</span></button>${s.role==="owner"&&importShop&&writable?`<button class="cloud-link" data-import-cloud-shop="${s.id}" type="button">Importer la démo locale « ${escapeHtml(importShop.name)} »</button>`:""}</article>`;
        }).join("");
        const ownerShopCount=cloudShops.filter(s=>s.role==="owner").length;
        const canManageShops=!cloudShops.length||ownerShopCount>0;
        const hasCurrentSubscription=cloudSubscription?.status==="active"||cloudSubscription?.status==="trialing";
        const withinShopQuota=Number.isInteger(cloudSubscription?.max_shops)&&ownerShopCount<cloudSubscription.max_shops;
        const canCreate=canManageShops&&(
          ownerShopCount===0&&!cloudSubscription
          ||hasCurrentSubscription&&withinShopQuota
        );
        if(!canCreate&&cloudViewMode==="create")cloudViewMode="shops";
        const returnShop=cloudShops.find(s=>s.id===cloudReturnShopId);
        const pageTitle=cloudViewMode==="create"?"Créer une boutique":"Mes boutiques";
        const backLink=cloudViewMode==="shops"?"":'<button class="cloud-link" id="cloud-show-shops" type="button">← Mes boutiques</button>';
        const isFirstShop=ownerShopCount===0;
        const selectedPlanCode=cloudCreateDraft?.planCode||cloudSubscription?.plan_code||landingSelectedPlanCode;
        const planPicker=isFirstShop&&!cloudSubscription
          ?`<section class="subscription-plan-picker"><h3>Choisissez votre formule Stokmo</h3><p>L’essai gratuit de 30 jours s’applique uniquement à cette première boutique. Les codes employés sont affectés à une boutique précise : chaque employé travaille dans sa boutique.</p>${cloudBillingError?`<p class="cloud-notice" role="alert">${escapeHtml(cloudBillingError)}</p>`:`<div class="subscription-plan-grid">${cloudSubscriptionPlans.map(plan=>subscriptionPlanOption(plan,selectedPlanCode,"first_shop_plan")).join("")}</div>`}</section>`
          :`<section class="subscription-plan-picker"><h3>Formule du compte</h3><p>${cloudSubscription?`${escapeHtml(cloudSubscription.plan_name)} · ${cloudSubscription.status==="trialing"?"essai en cours":cloudSubscription.status==="active"?"formule active":"formule expirée"}.`:"Votre formule est liée à la première boutique."} La création d’une boutique supplémentaire ne réinitialise pas l’essai de 30 jours.</p></section>`;
        const createForm=`<div class="cloud-create-layout">
          <form class="cloud-create" id="cloud-create-form">
            <label class="field-label" for="cloud-shop-name">Nom de la boutique</label><input class="field" id="cloud-shop-name" name="name" required maxlength="120" placeholder="Ex. Boutique Aïcha">
            <label class="field-label" for="cloud-location">Lieu / zone</label><input class="field" id="cloud-location" name="location" maxlength="120" placeholder="Ex. Calavi">
            <label class="field-label" for="cloud-phone">Téléphone de la boutique</label><input class="field" id="cloud-phone" name="phone" type="tel" maxlength="40" autocomplete="tel" placeholder="Ex. +229 01 23 45 67">
            ${importShop?`<label class="cloud-import-option"><input type="checkbox" name="import_local"><span>Importer les données locales de <strong>${escapeHtml(importShop.name)}</strong> (produits, ventes, clients et caisse)</span></label>`:""}
            <label class="field-label" for="cloud-sector">Activité</label><select class="field" id="cloud-sector" name="sector"><option>Cosmétiques & mèches</option><option>Téléphonie</option><option>Prêt-à-porter</option><option>Alimentation</option><option value="__other">Autre activité</option></select>
            <div class="form-group" id="cloud-other-sector-wrap" hidden><label class="field-label" for="cloud-other-sector">Précisez votre activité</label><input class="field" id="cloud-other-sector" name="other_sector" maxlength="80" placeholder="Ex. Quincaillerie"></div>
            ${planPicker}
            <button class="btn btn-primary" type="submit" ${!canCreate||(isFirstShop&&!cloudSubscription&&!cloudSubscriptionPlans.length)?"disabled":""}>Créer la boutique</button>
          </form>
          <aside class="cloud-create-summary">
            <span class="cloud-summary-eyebrow">ESSAI 30 JOURS</span>
            <h3>Un espace à votre nom</h3>
            <div class="cloud-summary-item"><span>Rôle attribué</span><strong>Patron</strong><small>Vous aurez accès à toute la gestion de votre boutique.</small></div>
            <div class="cloud-summary-item"><span>Après l’essai</span><strong>Offres dès 5 000 XOF / mois</strong><small>Sans débit automatique. L’espace passe en lecture seule jusqu’au paiement confirmé.</small></div>
            <div class="cloud-summary-item"><span>Votre équipe</span><small>Créez des codes employés pour chaque boutique, dans les limites de votre formule. Chaque employé travaille avec sa boutique.</small></div>
          </aside>
        </div>`;
        if(cloudViewMode==="create"){
          panel=createForm;
        }else{
          panel=`${returnShop?`<button class="btn btn-primary cloud-return-button" id="cloud-return-shop" type="button">← Retour à ${escapeHtml(returnShop.name)}</button>`:""}
            ${cloudShops.length?`<div class="cloud-shop-list">${cards}</div>`:`<section class="cloud-empty-state"><div class="cloud-empty-icon" aria-hidden="true"><svg viewBox="0 0 48 48"><path d="M7 20h34v22H7zM4 20l4-13h32l4 13M4 20a5 5 0 0 0 10 0 5 5 0 0 0 10 0 5 5 0 0 0 10 0 5 5 0 0 0 10 0M17 42V29h14v13"/></svg></div><h3>Créez votre première boutique</h3><p>Gérez votre stock, votre caisse et vos ventes depuis un seul espace.</p>${canCreate?'<button class="btn btn-primary" id="cloud-new-shop" type="button">＋ Nouvelle boutique</button>':""}</section>`}
            ${cloudShops.length&&canCreate?'<div class="cloud-shop-actions"><button class="btn btn-primary" id="cloud-new-shop" type="button">＋ Nouvelle boutique</button></div>':""}`;
        }
        const manageBilling=canManageShops?'<button class="btn btn-sm" id="cloud-manage-subscription" type="button">Offre & abonnement</button>':"";
        panel=`<div class="cloud-connected-heading">${backLink&&cloudViewMode!=="shops"?backLink:""}<h2>${pageTitle}</h2>${manageBilling}</div>${cloudBillingError&&cloudViewMode==="shops"?`<p class="cloud-notice" role="alert">${escapeHtml(cloudBillingError)}</p>`:""}${panel}`;
      }
      const connected=!!cloudUser;
      const metadataAccountName=String(cloudUser?.user_metadata?.full_name??cloudUser?.user_metadata?.name??"").trim();
      const accountName=metadataAccountName&&!metadataAccountName.includes("@")?metadataAccountName.slice(0,48):"Mon espace";
      const accountInitials=accountName.split(/\s+/).slice(0,2).map(part=>part.charAt(0)).join("").toUpperCase();
      const authTitle=cloudLoginMode==="employee"?"Accès employé":cloudAuthMode==="signup"?"Créer un compte":"Connexion";
      return `<main class="cloud-page ${connected?"cloud-page-connected":""}">${connected?`<header class="cloud-topbar"><div class="cloud-topbar-left"><a class="cloud-brand" href="#accueil"><span class="brand-mark">S.</span><span>Stokmo</span></a></div><div class="cloud-topbar-account"><div class="cloud-account-identity"><span class="cloud-account-avatar" aria-hidden="true">${escapeHtml(accountInitials)}</span><span class="cloud-account-label">${escapeHtml(accountName)}</span></div><button class="cloud-signout-button" id="cloud-signout" type="button" aria-label="Se déconnecter">Déconnexion</button></div></header>`:authHeader}<section class="cloud-card ${connected?"cloud-card-wide":""}">${connected||cloudRecoveryMode?"":`<button class="site-link" id="cloud-back" type="button">← Retour au site</button><h1>${authTitle}</h1>`}${notice}${retry}${resendConfirmation}${panel}</section>${connected?'<footer class="cloud-footer"><span>Stokmo</span><span>Votre espace de gestion, simplement.</span><nav class="cloud-footer-legal" aria-label="Informations légales"><a href="#conditions-utilisation" data-legal="terms">Conditions d’utilisation</a><a href="#politique-confidentialite" data-legal="privacy">Confidentialité</a></nav></footer>':""}</main>`;
    }
    function openSubscriptionDialog(){
      if(!cloudUser||cloudUser.is_anonymous||cloudUser.user_metadata?.is_anonymous)return;
      const returnFocus=document.activeElement;
      let pendingPayment=pendingBillingPayment();
      let selectedPlanCode=pendingPayment?.plan||cloudSubscription?.plan_code||"croissance";
      const dialog=document.createElement("dialog");
      dialog.className="subscription-dialog";
      dialog.setAttribute("aria-labelledby","subscription-dialog-title");
      const renderDialog=()=>{
        const renewalBlocked=billingRenewalBlocked();
        const selectedPlan=cloudSubscriptionPlans.find(plan=>plan.code===selectedPlanCode);
        const pendingPlan=cloudSubscriptionPlans.find(plan=>plan.code===pendingPayment?.plan);
        const lateReviewPayment=cloudPayments.find(payment=>payment.manual_review_required);
        const planOptions=cloudSubscriptionPlans.map(plan=>subscriptionPlanOption(plan,selectedPlanCode,"billing_plan",!!pendingPayment||!!lateReviewPayment)).join("");
        const payButton=renewalBlocked?"":lateReviewPayment
          ?'<button class="btn btn-primary billing-payment-button" type="button" disabled>Paiement en cours de vérification</button>'
          :pendingPayment
          ?`<button class="btn btn-primary billing-payment-button" id="billing-payment-button" type="button">${pendingPayment.checkout_url?"Reprendre le paiement":"Réessayer la préparation du paiement"}${pendingPlan?` · ${escapeHtml(pendingPlan.name)}`:""}</button>`
          :`<button class="btn btn-primary billing-payment-button" id="billing-payment-button" type="button" ${selectedPlan?"":"disabled"}>${selectedPlan?`${cloudSubscription?.status==="active"?"Renouveler":"Payer"} ${escapeHtml(xofMoney(selectedPlan.monthly_price_fcfa))}`:"Offres indisponibles"}</button>`;
        const history=cloudPayments.length
          ?`<div class="billing-history">${cloudPayments.map(payment=>{const status=billingPaymentStatus(payment);return `<div class="billing-history-row"><span><strong>${escapeHtml(payment.plan)}</strong><small>${dateLabel(payment.created_at)}</small></span><span><strong>${escapeHtml(xofMoney(payment.amount_xof))}</strong><small class="billing-status-${escapeHtml(status)}">${billingPaymentStatusLabel(status)}</small></span></div>`}).join("")}</div>`
          :'<p class="cloud-muted">Aucun paiement enregistré.</p>';
        const statusBadge=subscriptionStatusBadge();
        dialog.innerHTML=`<header class="subscription-dialog-head"><div><p class="cloud-summary-eyebrow">STOKMO · FORMULE & PAIEMENTS</p><h2 id="subscription-dialog-title">Votre formule</h2></div><button class="legal-dialog-close" id="subscription-dialog-close" type="button" aria-label="Fermer">×</button></header>${statusBadge?`<p class="subscription-status-badge">${escapeHtml(statusBadge)}</p>`:""}<p class="subscription-status-copy">${escapeHtml(subscriptionStatusCopy())}</p>${lateReviewPayment?'<p class="billing-review-note" role="alert">Un paiement a été confirmé après le délai de 15 minutes. Votre formule n’a pas été activée et ce paiement doit être vérifié. N’effectuez pas un autre paiement avant le retour de l’assistance Stokmo.</p>':""}${cloudBillingError?`<p class="cloud-notice" role="alert">${escapeHtml(cloudBillingError)}</p>`:""}${renewalBlocked?`<p class="billing-renewal-note">${escapeHtml(billingRenewalMessage())}</p>`:`<div class="subscription-plan-grid">${planOptions}</div>`}${pendingPayment&&!renewalBlocked?'<p class="billing-pending-note">Vous avez 15 minutes pour terminer ce paiement. Passé ce délai, il sera annulé et vous pourrez réessayer.</p>':""}<div class="subscription-dialog-actions">${payButton}<button class="btn" id="billing-refresh" type="button">Actualiser le statut</button></div><section class="billing-history-section"><h3>Historique des paiements</h3>${history}</section>${renewalBlocked?"":'<p class="billing-security-note">Après confirmation de votre paiement, votre formule sera activée.</p>'}`;
        dialog.querySelector("#subscription-dialog-close").onclick=()=>dialog.close();
        dialog.querySelector("#billing-refresh").onclick=async event=>{
          const button=event.currentTarget;
          button.disabled=true;
          await loadOwnerBilling();
          pendingPayment=pendingBillingPayment();
          if(pendingPayment)selectedPlanCode=pendingPayment.plan;
          if(screen==="app")render();
          renderDialog();
        };
        dialog.querySelectorAll('input[name="billing_plan"]').forEach(input=>input.addEventListener("change",()=>{
          selectedPlanCode=input.value;
          renderDialog();
        }));
        const paymentButton=dialog.querySelector("#billing-payment-button");
        if(paymentButton)paymentButton.onclick=async event=>{
            if(pendingPayment?.checkout_url){window.location.assign(pendingPayment.checkout_url);return}
            await startGeniusPayCheckout(pendingPayment?.plan||selectedPlanCode,event.currentTarget);
          };
      };
      renderDialog();
      dialog.addEventListener("click",event=>{if(event.target===dialog)dialog.close()});
      dialog.addEventListener("close",()=>{
        dialog.remove();
        if(returnFocus?.isConnected)returnFocus.focus();
      });
      document.body.appendChild(dialog);
      dialog.showModal();
    }
    async function startGeniusPayCheckout(planCode,button){
      try{
        const checkout=await runCloudAction("billing",button,"Préparation du paiement…",async()=>{
          const {data,error}=await supabaseClient.functions.invoke("geniuspay-checkout",{body:{plan_code:planCode}});
          if(error){
            let message=error.message;
            if(error.context&&typeof error.context.json==="function"){
              const details=await error.context.json().catch(()=>null);
              if(typeof details?.error==="string")message=details.error;
            }
            throw new Error(message);
          }
          if(!checkoutUrlIsSafe(data?.checkout_url))throw new Error("Le lien de paiement reçu n’est pas valide.");
          return data;
        });
        window.location.assign(checkout.checkout_url);
      }catch(error){
        toast(userFacingMessage(error.message,"Le paiement n’a pas pu être préparé. Réessayez."));
      }
    }
    function checkoutUrlIsSafe(value){
      if(typeof value!=="string")return false;
      try{
        const url=new URL(value);
        return url.protocol==="https:"&&!!url.hostname&&!url.username&&!url.password;
      }catch{return false}
    }
    function cleanPasswordRecoveryUrl(){
      const url=new URL(window.location.href);
      const sensitiveParams=["code","access_token","refresh_token","token_type","expires_in","expires_at","error","error_code","error_description","type"];
      sensitiveParams.forEach(key=>url.searchParams.delete(key));
      const hashParams=new URLSearchParams(url.hash.replace(/^#/,""));
      if(sensitiveParams.some(key=>hashParams.has(key)))url.hash="";
      window.history.replaceState(window.history.state,document.title,`${url.pathname}${url.search}${url.hash}`);
    }
    function isInvalidRecoveryLinkError(error){
      return /(?:otp|recovery|token).*(?:expired|invalid)|(?:expired|invalid).*(?:otp|recovery|token)|email link.*(?:expired|invalid)|(?:expired|invalid).*email link|auth session missing/i.test(String(error?.message||""));
    }
    function bindPasswordRecovery(){
      const forgotButton=document.getElementById("cloud-forgot-password");
      if(forgotButton)forgotButton.onclick=()=>{
        cloudEmail=document.getElementById("cloud-email").value.trim();
        cloudRecoveryMode="request";cloudNotice="";cloudNoticeType="error";render();
      };
      const backButton=document.getElementById("cloud-recovery-back");
      if(backButton)backButton.onclick=()=>{
        cloudRecoveryMode="";cloudNotice="";cloudNoticeType="error";cloudAuthMode="login";render();
      };
      const resendButton=document.getElementById("cloud-recovery-resend");
      if(resendButton)resendButton.onclick=()=>{
        cloudRecoveryMode="request";cloudNotice="";cloudNoticeType="error";render();
      };
      const requestForm=document.getElementById("cloud-recovery-request-form");
      if(requestForm)requestForm.onsubmit=async event=>{
        event.preventDefault();
        if(cloudLoading)return;
        const form=new FormData(requestForm),email=String(form.get("email")).trim();
        cloudEmail=email;
        startCloudLoading("sendPasswordRecovery");cloudNotice="";cloudNoticeType="error";render();
        try{
          const {error}=await supabaseClient.auth.resetPasswordForEmail(email,{redirectTo:window.location.origin+window.location.pathname});
          if(error)throw error;
          cloudNotice="Si un compte est associé à cette adresse e-mail, un lien de réinitialisation vient d’être envoyé. Vérifiez votre boîte de réception et vos courriers indésirables.";
          cloudNoticeType="success";
        }catch(error){
          cloudNotice=userFacingMessage(error?.message,"L’envoi n’a pas pu aboutir. Vérifiez votre connexion, puis réessayez.");
          cloudNoticeType="error";
        }
        finishCloudLoading();render();
      };
      const passwordInput=document.getElementById("cloud-recovery-password");
      const confirmInput=document.getElementById("cloud-recovery-confirm");
      const bindToggle=(input,button,label)=>{
        if(!input||!button)return;
        button.onclick=()=>{
          const show=input.type==="password";
          input.type=show?"text":"password";button.textContent=show?"Masquer":"Afficher";
          button.setAttribute("aria-label",`${show?"Masquer":"Afficher"} ${label}`);
          button.setAttribute("aria-pressed",String(show));
        };
      };
      bindToggle(passwordInput,document.getElementById("cloud-recovery-password-toggle"),"le nouveau mot de passe");
      bindToggle(confirmInput,document.getElementById("cloud-recovery-confirm-toggle"),"la confirmation du nouveau mot de passe");
      const updateForm=document.getElementById("cloud-recovery-update-form");
      if(!updateForm)return;
      const validateRecoveryPassword=()=>{
        const message=ownerPasswordPolicyMessage(passwordInput.value);
        passwordInput.setCustomValidity(message);
        if(message)passwordInput.setAttribute("aria-invalid","true");
        else passwordInput.removeAttribute("aria-invalid");
      };
      const validateMatch=()=>{
        const mismatch=confirmInput.value!==""&&confirmInput.value!==passwordInput.value;
        confirmInput.setCustomValidity(mismatch?"Les mots de passe ne correspondent pas.":"");
        if(mismatch)confirmInput.setAttribute("aria-invalid","true");
        else confirmInput.removeAttribute("aria-invalid");
      };
      passwordInput.addEventListener("input",()=>{validateRecoveryPassword();validateMatch()});
      confirmInput.addEventListener("input",validateMatch);
      updateForm.onsubmit=async event=>{
        event.preventDefault();
        if(cloudLoading)return;
        const password=passwordInput.value;
        validateRecoveryPassword();
        validateMatch();
        if(!updateForm.reportValidity())return;
        startCloudLoading("updatePassword");cloudNotice="";cloudNoticeType="error";render();
        try{
          const {data,error}=await supabaseClient.auth.updateUser({password});
          if(error)throw error;
          cleanPasswordRecoveryUrl();
          cloudRecoveryMode="";cloudUser=data.user||cloudUser;cloudSessionChecked=true;
          cloudViewMode="shops";cloudNotice="";cloudLoading=false;cloudAction="";
          toast("Votre mot de passe a bien été mis à jour.");
          startCloudLoading("restore");render();
          try{
            await loadCloudShops();
            if(cloudShops.length===1){
              await openCloudShop(cloudShops[0].id);
            }else{
              finishCloudLoading(true);render();
            }
          }catch(loadError){
            finishCloudLoading();
            cloudNotice="Impossible de charger votre espace après la mise à jour. Actualisez la page pour réessayer.";
            cloudNoticeType="error";render();
          }
          return;
        }catch(error){
          finishCloudLoading();
          if(isInvalidRecoveryLinkError(error)){
            cloudUser=null;cloudRecoveryMode="invalid";
            cloudNotice="";
          }else{
            cloudRecoveryMode="update";
            cloudNotice=userFacingMessage(error?.message,"Impossible de modifier le mot de passe. Réessayez.");
          }
          cloudNoticeType="error";render();
        }
      };
    }
    function bindCloud(){
      const returnToLanding=()=>{screen="landing";cloudRecoveryMode="";cloudNotice="";render()};
      const backButton=document.getElementById("cloud-back");
      if(backButton)backButton.onclick=returnToLanding;
      const authLogo=document.querySelector(".cloud-auth-header .landing-brand");
      if(authLogo)authLogo.onclick=event=>{event.preventDefault();returnToLanding()};
      const retryButton=document.getElementById("cloud-timeout-retry");
      if(retryButton)retryButton.onclick=retryCloudState;
      bindPasswordRecovery();
      if(cloudRecoveryMode==="pending")return;
      if(!supabaseClient||cloudLoading)return;
      if(!cloudSessionChecked){restoreCloudSession();return}
      if(!cloudUser){
        if(cloudLoginMode==="employee"){
          const ownerLoginButton=document.getElementById("cloud-owner-login");
          if(ownerLoginButton)ownerLoginButton.onclick=()=>{cloudLoginMode="owner";cloudAuthMode="login";cloudNotice="";render()};
          const passwordToggle=document.getElementById("cloud-employee-password-toggle");
          if(passwordToggle)passwordToggle.onclick=()=>{
            const input=document.getElementById("cloud-employee-password"),show=input.type==="password";
            input.type=show?"text":"password";passwordToggle.textContent=show?"Masquer":"Afficher";
            passwordToggle.setAttribute("aria-label",show?"Masquer le mot de passe":"Afficher le mot de passe");
            passwordToggle.setAttribute("aria-pressed",String(show));
          };
          const employeeForm=document.getElementById("cloud-employee-auth-form");
          if(employeeForm)employeeForm.onsubmit=async e=>{
            e.preventDefault();if(cloudLoading)return;
            const form=new FormData(e.currentTarget),username=String(form.get("username")).trim().toLowerCase(),password=String(form.get("password"));
            startCloudLoading("auth");cloudNotice="";cloudNoticeType="error";cloudEmployeeUsername=username;render();
            try{
              const {data:sessionData,error:sessionError}=await supabaseClient.auth.getSession();
              if(sessionError)throw sessionError;
              const currentUser=sessionData.session?.user;
              if(currentUser?.is_anonymous||currentUser?.user_metadata?.is_anonymous)cloudUser=currentUser;
              else{
                const {data:authData,error:authError}=await supabaseClient.auth.signInAnonymously();
                if(authError)throw authError;
                cloudUser=authData.user;
              }
              const {data:shopId,error}=await supabaseClient.rpc("authenticate_shop_employee",{p_username:username,p_password:password});
              if(error)throw error;
              if(!shopId)throw new Error("Identifiant ou mot de passe incorrect. Réessayez dans quelques minutes.");
              cloudSessionChecked=true;await loadCloudShops();
              const employeeShop=cloudShops.find(s=>s.id===shopId&&s.role==="seller");
              if(!employeeShop||cloudShops.length!==1)throw new Error(cloudNotice||"Accès employé non disponible. Vérifiez vos identifiants.");
              cloudShops=[employeeShop];cloudViewMode="shops";
              cloudLoading=false;cloudAction="";await openCloudShop(shopId);return;
            }catch(error){
              let signOutError=null;
              try{const result=await supabaseClient.auth.signOut();signOutError=result.error}
              catch(cleanupError){signOutError=cleanupError}
              cloudUser=null;cloudShops=[];cloudSessionChecked=true;
              cloudNotice=signOutError?"La connexion n’a pas abouti. Actualisez la page avant de réessayer.":`Connexion impossible : ${userFacingMessage(error.message,"Vérifiez votre identifiant et votre mot de passe.")}`;
              cloudNoticeType="error";
            }
            cloudLoading=false;cloudAction="";render();
          };
          return;
        }
        const employeeModeButton=document.getElementById("cloud-employee-mode");
        if(employeeModeButton)employeeModeButton.onclick=()=>{cloudLoginMode="employee";cloudAuthMode="login";cloudCanResendConfirmation=false;cloudNotice="";render()};
        const resendButton=document.getElementById("cloud-resend-confirmation");
        if(resendButton)resendButton.onclick=async()=>{
          if(cloudLoading)return;
          startCloudLoading("resendConfirmation");cloudNotice="";cloudNoticeType="error";render();
          try{
            const resendOptions=window.location.protocol==="file:"?undefined:{emailRedirectTo:window.location.origin};
            const {error}=await supabaseClient.auth.resend({type:"signup",email:cloudEmail,...(resendOptions?{options:resendOptions}:{})});
            if(error){cloudNotice=`Renvoi impossible : ${userFacingMessage(error.message)}`;cloudNoticeType="error"}
            else{cloudNotice="Demande de renvoi envoyée. Vérifiez aussi les courriers indésirables et l’onglet Promotions.";cloudNoticeType="success"}
          }catch(error){cloudNotice=`Renvoi impossible : ${userFacingMessage(error.message,"Vérifiez votre connexion Internet.")}`;cloudNoticeType="error"}
          cloudLoading=false;cloudAction="";render();
        };
        document.getElementById("cloud-auth-toggle").onclick=()=>{cloudEmail=document.getElementById("cloud-email").value.trim();cloudAuthMode=cloudAuthMode==="signup"?"login":"signup";cloudCanResendConfirmation=false;cloudNotice="";render()};
        const bindAuthPasswordToggle=(inputId,buttonId,label)=>{
          const input=document.getElementById(inputId),button=document.getElementById(buttonId);
          if(!input||!button)return;
          button.onclick=()=>{
            const show=input.type==="password";
            input.type=show?"text":"password";button.textContent=show?"Masquer":"Afficher";
            button.setAttribute("aria-label",`${show?"Masquer":"Afficher"} ${label}`);
            button.setAttribute("aria-pressed",String(show));
          };
        };
        bindAuthPasswordToggle("cloud-password","cloud-password-toggle","le mot de passe");
        bindAuthPasswordToggle("cloud-password-confirm","cloud-password-confirm-toggle","la confirmation du mot de passe");
        const passwordInput=document.getElementById("cloud-password"),confirmPasswordInput=document.getElementById("cloud-password-confirm");
        const validatePasswordStrength=()=>{
          if(!confirmPasswordInput)return;
          const message=passwordInput.value?ownerPasswordPolicyMessage(passwordInput.value):"";
          passwordInput.setCustomValidity(message);
          if(message)passwordInput.setAttribute("aria-invalid","true");
          else passwordInput.removeAttribute("aria-invalid");
        };
        if(confirmPasswordInput){
          const validatePasswordMatch=()=>{
            const mismatch=confirmPasswordInput.value!==""&&confirmPasswordInput.value!==passwordInput.value;
            confirmPasswordInput.setCustomValidity(mismatch?"Les mots de passe ne correspondent pas.":"");
            if(mismatch)confirmPasswordInput.setAttribute("aria-invalid","true");
            else confirmPasswordInput.removeAttribute("aria-invalid");
          };
          passwordInput.addEventListener("input",()=>{validatePasswordStrength();validatePasswordMatch()});
          confirmPasswordInput.addEventListener("input",validatePasswordMatch);
        }
        document.getElementById("cloud-auth-form").onsubmit=async e=>{
          e.preventDefault();if(cloudLoading)return;
          const form=new FormData(e.currentTarget),email=String(form.get("email")).trim(),password=String(form.get("password")),submittedMode=cloudAuthMode;
          const selectedPlanForEmail=savedPlanSelection(email);
          if(selectedPlanForEmail)landingSelectedPlanCode=selectedPlanForEmail;
          else if(email)landingSelectedPlanCode="croissance";
          storePlanSelection(landingSelectedPlanCode,email);
          if(submittedMode==="signup"){
            validatePasswordStrength();
            if(passwordInput.validationMessage){
              passwordInput.reportValidity();
              return;
            }
            if(password!==String(form.get("confirm_password"))){
              confirmPasswordInput.setCustomValidity("Les mots de passe ne correspondent pas.");
              confirmPasswordInput.reportValidity();
              return;
            }
          }
          startCloudLoading("auth");cloudEmail=email;cloudCanResendConfirmation=false;cloudNotice="";cloudNoticeType="error";render();
          try{
            const signUpOptions=window.location.protocol==="file:"?undefined:{emailRedirectTo:window.location.origin};
            const result=submittedMode==="signup"
              ?await supabaseClient.auth.signUp({email,password,...(signUpOptions?{options:signUpOptions}:{})})
              :await supabaseClient.auth.signInWithPassword({email,password});
            if(result.error){
              cloudNotice=userFacingMessage(result.error.message,"Impossible de créer le compte ou de se connecter. Vérifiez vos informations, puis réessayez.");cloudNoticeType="error";
              cloudCanResendConfirmation=submittedMode==="signup"&&/error sending confirmation email|confirmation email.*(?:send|delivery)|failed to send.*email/i.test(result.error.message);
            }
            else if(submittedMode==="signup"&&!result.data.session){
              cloudAuthMode="login";cloudEmail=email;cloudCanResendConfirmation=true;cloudNotice="Compte créé. Confirmez votre adresse avec le message reçu, puis connectez-vous ici.";cloudNoticeType="success";
            }else{cloudUser=result.data.user;cloudViewMode="shops";cloudNotice="";cloudNoticeType="error"}
            cloudSessionChecked=true;
            if(cloudUser)await loadCloudShops();
            if(cloudUser&&cloudShops.length===1){
              cloudLoading=false;cloudAction="";
              await openCloudShop(cloudShops[0].id);
              handleBillingReturn();
              return;
            }
            if(cloudUser)cloudViewMode="shops";
          }catch(error){cloudNotice=`Connexion impossible : ${userFacingMessage(error.message,"Vérifiez votre connexion Internet, puis réessayez.")}`;cloudNoticeType="error"}
          cloudLoading=false;cloudAction="";render();handleBillingReturn();
        };
        return;
      }
      const newShopButton=document.getElementById("cloud-new-shop");
      if(newShopButton)newShopButton.onclick=()=>{cloudViewMode="create";cloudNotice="";render()};
      const showShopsButton=document.getElementById("cloud-show-shops");
      if(showShopsButton)showShopsButton.onclick=()=>{cloudViewMode="shops";cloudNotice="";render()};
      const manageBillingButton=document.getElementById("cloud-manage-subscription");
      if(manageBillingButton)manageBillingButton.onclick=openSubscriptionDialog;
      const returnShopButton=document.getElementById("cloud-return-shop");
      if(returnShopButton&&cloudReturnShopId)returnShopButton.onclick=()=>openCloudShop(cloudReturnShopId);
      document.querySelectorAll("[data-open-cloud-shop]").forEach(button=>button.onclick=()=>openCloudShop(button.dataset.openCloudShop));
      document.querySelectorAll("[data-import-cloud-shop]").forEach(button=>button.onclick=()=>importLocalShopIntoCloud(button.dataset.importCloudShop));
      const signoutButton=document.getElementById("cloud-signout");
      if(signoutButton)signoutButton.onclick=()=>signOutCloud(signoutButton);
      const cloudBrand=document.querySelector(".cloud-topbar .cloud-brand");
      if(cloudBrand)cloudBrand.onclick=event=>{
        event.preventDefault();
        view="dashboard";cloudViewMode="shops";cloudSessionChecked=false;render();
      };
      const createForm=document.getElementById("cloud-create-form");
      if(createForm&&cloudCreateDraft){
        createForm.elements.namedItem("name").value=cloudCreateDraft.name;
        createForm.elements.namedItem("location").value=cloudCreateDraft.location;
        createForm.elements.namedItem("phone").value=cloudCreateDraft.phone;
        const planInput=createForm.querySelector(`input[name="first_shop_plan"][value="${cloudCreateDraft.planCode}"]`);
        if(planInput)planInput.checked=true;
        const importInput=createForm.elements.namedItem("import_local");
        if(importInput)importInput.checked=cloudCreateDraft.importLocal;
      }
      const cloudSector=document.getElementById("cloud-sector");
      if(cloudSector&&cloudCreateDraft)cloudSector.value=cloudCreateDraft.sector;
      if(cloudSector)bindOtherSector(cloudSector,"cloud-other-sector-wrap","cloud-other-sector");
      if(createForm)createForm.querySelectorAll('input[name="first_shop_plan"]').forEach(input=>input.addEventListener("change",()=>{
        landingSelectedPlanCode=input.value;
        storePlanSelection(landingSelectedPlanCode,cloudEmail);
      }));
      if(cloudCreateDraft){
        const otherSector=document.getElementById("cloud-other-sector");
        if(otherSector)otherSector.value=cloudCreateDraft.otherSector;
      }
      if(createForm)createForm.onsubmit=async e=>{
        e.preventDefault();const form=new FormData(e.currentTarget);
        const sector=String(form.get("sector"))==="__other"?String(form.get("other_sector")||"").trim():String(form.get("sector"));
        if(!sector){document.getElementById("cloud-other-sector").focus();return}
        cloudCreateDraft={name:String(form.get("name")||"").trim(),location:String(form.get("location")||"").trim(),phone:String(form.get("phone")||"").trim(),sector:String(form.get("sector")||""),otherSector:String(form.get("other_sector")||"").trim(),importLocal:form.get("import_local")==="on",planCode:String(form.get("first_shop_plan")||cloudSubscription?.plan_code||landingSelectedPlanCode)};
        const importSource=localShopForImport();
        const importSnapshot=form.get("import_local")==="on"&&importSource?localShopSnapshot(importSource.id):null;
        startCloudLoading("createShop");cloudNotice="";cloudNoticeType="error";render();
        try{
          const {data:shopId,error}=await supabaseClient.rpc("create_shop",{p_name:String(form.get("name")).trim(),p_sector:sector,p_plan_code:cloudCreateDraft.planCode,p_location:String(form.get("location")||"").trim(),p_phone:String(form.get("phone")||"").trim()});
          if(error?.code==="PGRST202"){
            cloudNotice="La création de boutique est momentanément indisponible. Réessayez plus tard.";
            cloudNoticeType="error";
          }else if(error){cloudNotice=userFacingMessage(error.message);cloudNoticeType="error"}
          else{
            cloudCreateDraft=null;
            clearPlanSelection();
            if(importSnapshot){
              const {error:importError}=await supabaseClient.rpc("import_shop_snapshot",{p_shop_id:shopId,p_snapshot:importSnapshot});
              if(importError){
                cloudNotice="Boutique créée, mais l’import n’a pas abouti. Vous pouvez importer vos données depuis la boutique, ou réessayer plus tard.";
                cloudNoticeType="error";await loadCloudShops();cloudLoading=false;cloudAction="";render();return;
              }
            }
            await loadCloudShops();
            cloudViewMode="shops";
            cloudLoading=false;cloudAction="";
            await openCloudShop(shopId);
            return;
          }
        }catch(error){cloudNotice=`Création impossible : ${userFacingMessage(error.message,"vérifiez votre connexion Internet.")}`;cloudNoticeType="error"}
        cloudLoading=false;cloudAction="";render();
      };
    }
    async function signOutCloud(button=null){
      clearPlanSelection();
      const returnToApp=screen==="app";
      try{
        await runCloudAction("signout",button,"Déconnexion en cours…",async()=>{
          const {error}=await supabaseClient.auth.signOut();
          if(error)throw error;
        });
      }catch(error){
        const message=`Déconnexion impossible : ${userFacingMessage(error.message,"Vérifiez votre connexion, puis réessayez.")}`;
        if(returnToApp)toast(message);
        else{cloudNotice=message;cloudNoticeType="error";render()}
        return;
      }
      cloudEmail=cloudUser?.email||cloudEmail;
      leaveCloudWorkspace();
      removeCloudWorkspaceCache();
      cloudUser=null;cloudShops=[];cloudEmployeeUsername="";cloudEmployeeAccesses=[];
      cloudSubscription=null;cloudSubscriptionPlans=[];cloudPayments=[];cloudSubscriptionNotifications=[];cloudBillingError="";
      cloudAccessLoadedForShop="";cloudAccessLoadingForShop="";cloudAccessLoadErrorForShop="";
      cloudActiveShop=null;cloudActiveRole="";cloudReturnShopId=null;pendingCloudShopId=null;
      cloudLoginMode="owner";cloudAuthMode="login";cloudCanResendConfirmation=false;
      cloudSessionChecked=true;cloudViewMode="auth";cloudNotice="Vous êtes déconnecté.";cloudNoticeType="success";
      screen="cloud";view="dashboard";cart=[];render();
    }
    async function restoreCloudSession(){
      startCloudLoading("restore");cloudNotice="";cloudNoticeType="error";
      try{
        const {data,error}=await supabaseClient.auth.getSession();
        if(error)throw error;
        cloudUser=data.session?.user||null;
        cloudSessionChecked=true;
        const anonymousUser=!!(cloudUser?.is_anonymous||cloudUser?.user_metadata?.is_anonymous);
        if(cloudLoginMode==="employee"&&cloudUser&&!anonymousUser){
          const {error:signOutError}=await supabaseClient.auth.signOut();
          if(signOutError)throw signOutError;
          cloudUser=null;cloudShops=[];cloudSessionChecked=true;
        }
        cloudEmployeeUsername="";
        if(cloudUser)await loadCloudShops();
        if(anonymousUser&&cloudShops.length===1){
          const {data:employeeUsername,error:usernameError}=await supabaseClient.rpc("get_current_shop_employee_username");
          if(usernameError)throw usernameError;
          cloudEmployeeUsername=employeeUsername||"";
        }
        if(anonymousUser&&(cloudShops.length!==1||cloudShops[0].role!=="seller")){
          const {error:signOutError}=await supabaseClient.auth.signOut();
          if(signOutError)throw signOutError;
          cloudUser=null;cloudEmployeeUsername="";cloudShops=[];cloudSessionChecked=true;
          cloudNotice="Cet accès employé n’est plus disponible. Vérifiez vos identifiants auprès du patron.";
          cloudNoticeType="error";
        }
        if(cloudUser&&cloudViewMode==="auth")cloudViewMode="shops";
        if(pendingCloudShopId&&cloudUser){
          const restoredShop=cloudShops.find(s=>s.id===pendingCloudShopId);
          if(restoredShop){
            cloudLoading=false;cloudAction="";
            await openCloudShop(restoredShop.id,view);
            handleBillingReturn();
            return;
          }
          pendingCloudShopId=null;
        }
        if(cloudUser&&cloudShops.length===1){
          cloudLoading=false;cloudAction="";
          await openCloudShop(cloudShops[0].id,view);
          handleBillingReturn();
          return;
        }
      }catch(error){
        const anonymousUser=!!(cloudUser?.is_anonymous||cloudUser?.user_metadata?.is_anonymous);
        if(anonymousUser){
          try{await supabaseClient.auth.signOut()}
          catch{}
          cloudUser=null;cloudShops=[];cloudLoginMode="employee";cloudViewMode="auth";
          cloudNotice="Impossible de vérifier cet accès. Vérifiez votre connexion, puis réessayez.";
        }else cloudNotice="Impossible de charger votre espace. Vérifiez votre connexion Internet, puis actualisez la page.";
        cloudSessionChecked=true;
      }
      cloudLoading=false;cloudAction="";render();handleBillingReturn();
    }
    function handleBillingReturn(){
      if(!cloudBillingReturn||!cloudUser||cloudUser.is_anonymous||cloudUser.user_metadata?.is_anonymous)return;
      cloudBillingReturn=false;
      const url=new URL(window.location.href);
      url.searchParams.delete("billing_return");
      window.history.replaceState(null,document.title,url.toString());
      openSubscriptionDialog();
    }
    async function loadOwnerBilling(){
      const anonymousUser=!!(cloudUser?.is_anonymous||cloudUser?.user_metadata?.is_anonymous);
      if(!cloudUser||anonymousUser){
        cloudSubscription=null;cloudSubscriptionPlans=[];cloudPayments=[];cloudBillingError="";
        return;
      }
      try{
        const {error}=await supabaseClient.rpc("expire_owner_pending_geniuspay_payments");
        if(error)throw error;
      }catch(error){
      }
      const results=await Promise.allSettled([
        supabaseClient.from("subscription_plans").select("code,name,monthly_price_fcfa,features").eq("active",true).order("monthly_price_fcfa"),
        supabaseClient.rpc("get_owner_subscription"),
        supabaseClient.from("payments").select("id,plan,amount_xof,currency,provider,status,checkout_url,created_at,paid_at,manual_review_required").in("provider",["saspay","geniuspay"]).order("created_at",{ascending:false}).limit(10),
        supabaseClient.from("subscription_notifications").select("id,title,message,period_end,created_at").order("created_at",{ascending:false}).limit(5)
      ]);
      const errors=[];
      const [plansOutcome,subscriptionOutcome,paymentsOutcome,notificationsOutcome]=results;
      if(plansOutcome.status==="fulfilled"&&!plansOutcome.value.error){
        cloudSubscriptionPlans=plansOutcome.value.data||[];
      }else{
        cloudSubscriptionPlans=[];
        errors.push("Les offres sont momentanément indisponibles. Réessayez plus tard.");
      }
      if(subscriptionOutcome.status==="fulfilled"&&!subscriptionOutcome.value.error){
        const data=subscriptionOutcome.value.data;
        cloudSubscription=Array.isArray(data)?data[0]||null:data||null;
      }else{
        cloudSubscription=null;
        errors.push("Le statut de votre formule est momentanément indisponible. Réessayez plus tard.");
      }
      if(paymentsOutcome.status==="fulfilled"&&!paymentsOutcome.value.error){
        cloudPayments=paymentsOutcome.value.data||[];
      }else{
        cloudPayments=[];
        errors.push("L’historique des paiements est momentanément indisponible. Réessayez plus tard.");
      }
      if(notificationsOutcome.status==="fulfilled"&&!notificationsOutcome.value.error){
        const periodEnd=cloudSubscription?.status==="trialing"
          ?cloudSubscription.trial_ends_at
          :cloudSubscription?.current_period_ends_at;
        cloudSubscriptionNotifications=(notificationsOutcome.value.data||[])
          .filter(notification=>periodEnd&&new Date(notification.period_end).getTime()===new Date(periodEnd).getTime());
      }else{
        cloudSubscriptionNotifications=[];
      }
      cloudBillingError=errors.join(" ");
    }
    async function loadCloudShops(){
      const [members,shops]=await Promise.all([
        loadAllPages(()=>supabaseClient.from("shop_members").select("shop_id,role").eq("user_id",cloudUser.id).order("shop_id").order("role"),"les accès de boutique"),
        loadAllPages(()=>supabaseClient.from("shops").select("id,owner_id,name,sector,location,phone,created_at").order("created_at",{ascending:true}).order("id",{ascending:true}),"les boutiques")
      ]);
      const roles=new Map(members.map(m=>[m.shop_id,m.role]));
      cloudShops=(shops||[]).filter(s=>roles.has(s.id)).map(s=>({...s,role:roles.get(s.id)}));
      const anonymousUser=!!(cloudUser?.is_anonymous||cloudUser?.user_metadata?.is_anonymous);
      if(anonymousUser&&(cloudShops.length!==1||cloudShops[0].role!=="seller"))cloudShops=[];
      if(!anonymousUser){
        await loadOwnerBilling();
        cloudShops=cloudShops.map(shop=>({...shop,isLockedByQuota:shopIsLockedByQuota(shop)}));
      }else if(cloudShops.length===1){
        const employeeShop=cloudShops[0];
        try{
          const {data,error}=await supabaseClient.rpc("get_owner_subscription_state",{p_owner_id:employeeShop.owner_id});
          if(error)throw error;
          cloudSubscription=Array.isArray(data)?data[0]||null:data||null;
          const {data:locked,error:lockError}=await supabaseClient.rpc("shop_is_locked_by_subscription",{p_shop_id:employeeShop.id});
          if(lockError)throw lockError;
          employeeShop.isLockedByQuota=locked===true;
        }catch(error){
          cloudSubscription=null;
          employeeShop.isLockedByQuota=true;
        }
      }
    }
    async function openCloudShop(shopId,restoreView=null){
      pendingCloudShopId=shopId;
      if(restoreView!=="team")cloudCreatedEmployeeCredential=null;
      if(cloudActiveShop?.id!==shopId)stopCloudShopRealtime();
      const selected=cloudShops.find(s=>s.id===shopId);
      startCloudLoading("openShop");cloudNotice="";render();
      try{
        if(!selected)throw new Error("Cette boutique n’est plus accessible avec ce compte.");
        cloudReturnShopId=shopId;
        cloudEmployeeAccesses=[];cloudAccessLoadedForShop="";cloudAccessLoadingForShop="";cloudAccessLoadErrorForShop="";
        cloudCashSummary=null;cloudCashSummaryLoadedForShop="";cloudCashSummaryLoadingForShop="";cloudCashSummaryErrorForShop="";
        cloudCashHistory=[];cloudCashHistoryLoadedForShop="";cloudCashHistoryLoadingForShop="";cloudCashHistoryErrorForShop="";
        if(!cloudActiveShop&&db.currentShopId&&!cloudShops.some(s=>s.id===db.currentShopId))lastLocalShopId=db.currentShopId;
        const data=await loadCloudWorkspace(shopId,selected.role);
        cloudActiveShop=selected;cloudActiveRole=selected.role;
        db.shops=db.shops.filter(s=>s.id!==shopId).concat([{...selected}]);
        db.currentShopId=shopId;
        db.products=db.products.filter(p=>p.shopId!==shopId).concat(data.products);
        db.customers=db.customers.filter(c=>c.shopId!==shopId).concat(data.customers);
        db.sales=db.sales.filter(s=>s.shopId!==shopId).concat(data.sales);
        db.suppliers=db.suppliers.filter(s=>s.shopId!==shopId).concat(data.suppliers);
        db.purchases=(db.purchases||[]).filter(p=>p.shopId!==shopId).concat(data.purchases);
        db.cash_registers=db.cash_registers.filter(r=>r.shopId!==shopId).concat(data.cash_registers);
        const ownerViews=["dashboard","pos","products","purchases","cash","reports","team"],sellerViews=["dashboard","pos","products","cash","reports"];
        screen="app";view=(selected.role==="owner"?ownerViews:sellerViews).includes(restoreView)?restoreView:selected.role==="owner"?"dashboard":"pos";cart=[];posQuery="";startCloudShopRealtime(shopId);render();
      }catch(error){
        stopCloudShopRealtime();pendingCloudShopId=null;cloudActiveShop=null;cloudActiveRole="";
        const anonymousUser=!!(cloudUser?.is_anonymous||cloudUser?.user_metadata?.is_anonymous);
        if(anonymousUser&&selected?.role==="seller"){
          try{await supabaseClient.auth.signOut()}
          catch{}
          cloudUser=null;cloudShops=[];cloudLoginMode="employee";cloudViewMode="auth";
          cloudNotice="Impossible d’ouvrir votre boutique. Vérifiez votre connexion, puis réessayez.";
        }else cloudNotice=`Ouverture impossible : ${userFacingMessage(error.message,"Vérifiez votre connexion Internet, puis réessayez.")}`;
        cloudNoticeType="error";
        screen="cloud";
      }finally{cloudLoading=false;cloudAction="";render()}
    }
    async function refreshCloudWorkspace(shopId=cloudActiveShop?.id,role=cloudActiveRole){
      if(!shopId)return;
      const data=await loadCloudWorkspace(shopId,role);
      db.products=db.products.filter(p=>p.shopId!==shopId).concat(data.products);
      db.customers=db.customers.filter(c=>c.shopId!==shopId).concat(data.customers);
      db.sales=db.sales.filter(s=>s.shopId!==shopId).concat(data.sales);
      db.suppliers=db.suppliers.filter(s=>s.shopId!==shopId).concat(data.suppliers);
      db.purchases=(db.purchases||[]).filter(p=>p.shopId!==shopId).concat(data.purchases);
      db.cash_registers=db.cash_registers.filter(r=>r.shopId!==shopId).concat(data.cash_registers);
    }
    async function importLocalShopIntoCloud(shopId){
      const source=localShopForImport();
      if(!source){cloudNotice="Aucune boutique locale à importer.";cloudNoticeType="error";render();return}
      if(!confirm(`Importer les produits, ventes, clients, arrivages et caisses de « ${source.name} » dans cette boutique ? L’import est possible une seule fois et uniquement si la boutique en ligne est vide.`))return;
      startCloudLoading("import");cloudNotice="";render();
      try{
        const {error}=await supabaseClient.rpc("import_shop_snapshot",{p_shop_id:shopId,p_snapshot:localShopSnapshot(source.id)});
        if(error)throw error;
        await openCloudShop(shopId);
      }catch(error){
        cloudNotice=`Import impossible : ${userFacingMessage(error.message,"Vérifiez votre connexion, puis réessayez.")}`;cloudNoticeType="error";
      }finally{cloudLoading=false;cloudAction="";render()}
    }
    function leaveCloudWorkspace(){
      stopCloudShopRealtime();
      cloudCreatedEmployeeCredential=null;
      cloudActiveShop=null;cloudActiveRole="";pendingCloudShopId=null;
      cloudCashSummary=null;cloudCashSummaryLoadedForShop="";cloudCashSummaryLoadingForShop="";cloudCashSummaryErrorForShop="";
      cloudCashHistory=[];cloudCashHistoryLoadedForShop="";cloudCashHistoryLoadingForShop="";cloudCashHistoryErrorForShop="";
      if(lastLocalShopId&&db.shops.some(local=>local.id===lastLocalShopId&&!cloudShops.some(online=>online.id===local.id)))db.currentShopId=lastLocalShopId;
      else db.currentShopId=db.shops.find(local=>!cloudShops.some(online=>online.id===local.id))?.id||null;
    }
    function removeCloudWorkspaceCache(){
      const onlineIds=new Set(cloudShops.map(s=>s.id));
      db.shops=db.shops.filter(s=>!onlineIds.has(s.id));
      db.products=db.products.filter(p=>!onlineIds.has(p.shopId));
      db.customers=db.customers.filter(c=>!onlineIds.has(c.shopId));
      db.sales=db.sales.filter(s=>!onlineIds.has(s.shopId));
      db.suppliers=db.suppliers.filter(s=>!onlineIds.has(s.shopId));
      db.purchases=(db.purchases||[]).filter(p=>!onlineIds.has(p.shopId));
      db.cash_registers=db.cash_registers.filter(r=>!onlineIds.has(r.shopId));
      save();
    }
    async function loadCloudWorkspace(shopId,role){
      const request=(table,columns="*",orderColumn="id")=>loadAllPages(
        ()=>supabaseClient.from(table).select(columns).eq("shop_id",shopId).order(orderColumn,{ascending:true}),
        table
      );
      const [rawProducts,rawCustomers,rawSales,rawRegisters]=await Promise.all([
        request("products"),request("customers"),request("sales"),request("cash_registers")
      ]);
      const [rawSaleItems,rawCosts]=await Promise.all([
        request("sale_items"),
        role==="owner"?request("product_costs","product_id,unit_cost","product_id"):Promise.resolve([])
      ]);
      const rawSaleCosts=role==="owner"?await request("sale_item_costs","sale_item_id,unit_cost","sale_item_id"): [];
      const costs=new Map(rawCosts.map(row=>[row.product_id,Number(row.unit_cost)]));
      const saleCosts=new Map(rawSaleCosts.map(row=>[row.sale_item_id,Number(row.unit_cost)]));
      const itemsBySale=new Map();
      for(const row of rawSaleItems){
        const rows=itemsBySale.get(row.sale_id)||[];
        rows.push({productId:row.product_id,code:row.product_code,name:row.product_name,qty:row.quantity,price:Number(row.unit_price),cost:saleCosts.get(row.id)||0});
        itemsBySale.set(row.sale_id,rows);
      }
      const paymentLabels={cash:"Espèces / Cash",mtn_momo:"MTN MoMo",moov_money:"Moov Money",celtiis:"Celtiis",card:"Carte",customer_credit:"Crédit client"};
      let rawSuppliers=[],rawPurchases=[],rawPurchaseItems=[];
      if(role==="owner"){
        const [suppliers,purchasesRows]=await Promise.all([
          request("suppliers"),request("purchase_orders")
        ]);
        rawSuppliers=suppliers;
        rawPurchases=purchasesRows;
        rawPurchaseItems=await request("purchase_items");
      }
      const suppliersById=new Map(rawSuppliers.map(s=>[s.id,s]));
      const purchases=rawPurchaseItems.map(item=>{
        const purchase=rawPurchases.find(p=>p.id===item.purchase_id),supplier=suppliersById.get(purchase?.supplier_id);
        return {id:item.id,shopId, supplierName:supplier?.name||"Fournisseur",productId:item.product_id,productName:item.product_name,qty:item.quantity,cost:Number(item.unit_cost),date:purchase?.received_at||new Date().toISOString()};
      });
      return{
        products:rawProducts.map(p=>({id:p.id,shopId,code:p.code,name:p.name,category:p.category,price:Number(p.price),stock:p.stock,threshold:p.alert_threshold,cost:costs.get(p.id)||0,active:p.is_active!==false})),
        customers:rawCustomers.map(c=>({id:c.id,shopId,name:c.name,phone:c.phone,createdAt:c.created_at})),
        sales:rawSales.map(s=>({id:s.id,shopId,number:s.receipt_number,items:itemsBySale.get(s.id)||[],subtotal:Number(s.subtotal),discount:Number(s.discount),total:Number(s.total),payment:paymentLabels[s.payment_method]||s.payment_method,received:Number(s.amount_received),change:Number(s.change_given),customerId:s.customer_id||"",customerName:s.customer_name,date:s.created_at,seller:s.seller_name||"—"})),
        suppliers:rawSuppliers.map(s=>({id:s.id,shopId,name:s.name,phone:s.phone})),
        purchases,
        cash_registers:rawRegisters.map(r=>({id:r.id,shopId,date:dateKey(r.opened_at),opening:Number(r.opening_amount),status:r.status,openedAt:r.opened_at,closedAt:r.closed_at,counted:r.counted_amount,gap:r.difference_amount,expected:r.expected_cash,openedByName:r.opened_by_name,closedByName:r.closed_by_name}))
      };
    }
    function landingPage(){const hasShop=!!shop();const enterLabel=hasShop?"Reprendre ma boutique":"Essayer la démo";return `<div class="landing"><div class="landing-wrap"><header class="landing-header"><a class="landing-brand" href="#accueil" aria-label="Stokmo, accueil"><span class="brand-mark">S.</span><span><span class="landing-brand-name" style="display:block">stokmo</span><span class="landing-brand-note">La boutique, bien tenue.</span></span></a><nav class="landing-nav" aria-label="Navigation principale"><a href="#suivi">Ce que Stokmo suit</a><a href="#usage">Comment ça marche</a><button class="btn" data-start="enter">${enterLabel} <span aria-hidden="true">→</span></button></nav></header><main><section class="landing-hero" id="accueil"><div><div class="landing-kicker">Caisse et stock, pensés pour le terrain</div><h1>À la fermeture,<br>les comptes <span>tombent juste.</span></h1><p class="landing-lead">Ventes, stock et caisse réunis au même endroit. En FCFA, avec les paiements que vos clients utilisent déjà. Vous voyez ce qui est vendu, ce qui reste et ce qu’il faut recommander.</p><div class="landing-actions"><button class="btn btn-primary" data-start="enter">${enterLabel} <span aria-hidden="true">→</span></button><button class="btn" data-start="setup">Créer mon espace</button></div><div class="landing-trust"><span><i></i>MTN MoMo et Moov Money</span><span><i></i>Reçus à partager sur WhatsApp</span><span><i></i>Essayez sans compte</span></div></div><div class="landing-art" aria-label="Aperçu du tableau de bord Stokmo"><div class="landing-window"><div class="window-top"><div class="window-dots"><i></i><i></i><i></i></div><span class="window-title">Boutique Aïcha · tableau de bord</span><span class="window-live">Caisse ouverte</span></div><div class="window-content"><div class="window-label">EXEMPLE · CHIFFRE D’AFFAIRES DU JOUR</div><div class="window-number">186 500 <small>FCFA</small></div><div class="window-chart"><svg viewBox="0 0 360 100" preserveAspectRatio="none" aria-hidden="true"><path d="M4 79 C32 74 34 66 64 68 S106 84 130 61 S168 52 192 59 S227 37 248 46 S279 23 300 31 S335 17 356 11"/><circle cx="356" cy="11" r="3.5"/></svg></div><div class="window-days"><span>Lun.</span><span>Mar.</span><span>Mer.</span><span>Jeu.</span><span>Ven.</span><span>Sam.</span><span>Auj.</span></div><div class="window-bottom"><div class="window-mini"><small>Ventes passées</small><strong>12 tickets</strong></div><div class="window-mini"><small>Bénéfice net</small><strong>42 000 FCFA</strong></div></div><div class="window-stock"><span>Parfum Oud Royal · PAR-008</span><b>2 EN STOCK</b></div></div></div><div class="receipt-card"><div class="receipt-kicker">Reçu · paiement mobile</div><div class="receipt-number">REC-2026-014</div><div class="receipt-item"><span>Wax Hollandais × 2</span><span>20 000</span></div><div class="receipt-pay"><span>MTN MoMo</span><strong>PAYÉ</strong></div></div></div></section><div class="landing-strip"><div class="landing-strip-inner"><span class="landing-strip-label">Les paiements de tous les jours</span><div class="landing-payments"><span>Espèces / Cash</span><span>MTN MoMo</span><span>Moov Money</span><span>Carte</span><span>Crédit client</span></div></div></div><section class="landing-section" id="suivi"><div class="landing-section-head"><div class="landing-kicker">Une vue claire, du matin au soir</div><h2>Chaque vente change quelque chose.<br>Stokmo suit le mouvement.</h2><p>Le stock baisse quand vous encaissez. La caisse distingue le cash du mobile money. Les chiffres ne restent pas dans un cahier oublié sous le comptoir.</p></div><div class="landing-features"><article class="landing-feature"><div class="feature-index">01 / VENDRE</div><h3>Un ticket, et c’est enregistré.</h3><p>Ajoutez les articles, appliquez une remise, choisissez le moyen de paiement. Le reçu s’imprime ou part sur WhatsApp.</p></article><article class="landing-feature"><div class="feature-index">02 / SUIVRE</div><h3>Le stock se met à jour.</h3><p>Voyez les quantités restantes et repérez les références à recommander avant la rupture.</p></article><article class="landing-feature"><div class="feature-index">03 / FERMER</div><h3>Comptez. Comparez. Comprenez.</h3><p>Le fond de caisse et les ventes en espèces donnent le montant attendu. L’écart apparaît au moment de la clôture.</p></article></div></section><section class="landing-flow" id="usage"><div class="landing-wrap"><div class="landing-section flow-layout"><div class="landing-section-head"><div class="landing-kicker">Pas de formation à prévoir</div><h2>On ouvre la boutique. Puis on travaille.</h2><p>Vous pouvez essayer avec un jeu de données concret, ou démarrer avec vos propres références.</p><div class="landing-actions"><button class="btn btn-primary" data-start="setup">Créer mon espace <span aria-hidden="true">→</span></button></div></div><div class="flow-list"><div class="flow-row"><div class="flow-num">01</div><div><h3>Donnez un nom à votre boutique</h3><p>Choisissez votre activité et indiquez qui gère l’espace.</p></div></div><div class="flow-row"><div class="flow-num">02</div><div><h3>Ajoutez vos produits ou regardez l’exemple</h3><p>Perruque, téléphone, tissu : le jeu de démo reprend des références familières et des montants en FCFA.</p></div></div><div class="flow-row"><div class="flow-num">03</div><div><h3>Passez votre première vente</h3><p>Le ticket se calcule, la monnaie s’affiche et le stock suit automatiquement.</p></div></div></div></div></div></section><section class="landing-cta"><div class="landing-wrap landing-cta-inner"><div><h2>La prochaine vente peut être la première bien suivie.</h2><p>Essayez Stokmo avec une boutique de démonstration, sans rien installer.</p></div><button class="btn btn-primary" data-start="enter">${enterLabel} <span aria-hidden="true">→</span></button></div></section></main><footer class="landing-footer"><div class="landing-wrap landing-footer-inner"><span class="landing-footer-brand">stokmo</span><span>Un outil de caisse et de stock pour les boutiques d’ici.</span><span>Données de démonstration conservées dans ce navigateur.</span></div></footer></div>`}
    function pricingSection(){
      const plans=[
        {code:"solo",name:"Solo",price:"5 000",badge:"1 boutique",features:["1 boutique maximum","Jusqu’à 2 codes employés par boutique","Toutes les fonctionnalités Stokmo"]},
        {code:"croissance",name:"Croissance",price:"10 000",badge:"Jusqu’à 5 boutiques",features:["Jusqu’à 5 boutiques","Codes employés illimités par boutique","Toutes les fonctionnalités Stokmo"]},
        {code:"reseau",name:"Réseau",price:"20 000",badge:"Jusqu’à 10 boutiques",features:["Jusqu’à 10 boutiques","Codes employés illimités par boutique","Toutes les fonctionnalités Stokmo"]}
      ];
      const selectedPlan=plans.find(plan=>plan.code===landingSelectedPlanCode)||plans[1];
      return `<section class="pricing" id="gratuit"><div class="landing-wrap"><header class="pricing-head"><div class="landing-kicker">Essai gratuit de 30 jours · première boutique</div><h2>Choisissez votre formule Stokmo</h2><p>L’essai de 30 jours s’applique uniquement à la première boutique créée. Les limites de boutiques et de codes employés dépendent de la formule choisie.</p></header><div class="public-plan-grid">${plans.map(plan=>`<article class="public-plan-card"><input class="public-plan-input" id="public-plan-${plan.code}" type="radio" name="public-plan" value="${plan.code}" aria-label="Choisir la formule ${plan.name}" ${plan.code===selectedPlan.code?"checked":""}><label class="public-plan-card-content" for="public-plan-${plan.code}"><span class="public-plan-badge">${plan.badge}</span><h3>${plan.name}</h3><p class="public-plan-price">${plan.price} <span>XOF / mois</span></p><ul>${plan.features.map(feature=>`<li>${feature}</li>`).join("")}</ul></label><button class="btn btn-primary public-plan-action" type="button" data-plan-code="${plan.code}" aria-label="Créer mon espace avec la formule ${plan.name}">Créer mon espace</button></article>`).join("")}</div><p class="pricing-team-note">Les codes employés sont affectés à une boutique précise : chaque employé travaille uniquement dans sa boutique.</p></div></section>`;
    }
    function landingAudience(){
      const profiles=[
        ["Boutiques & Prêt-à-porter","Suivez vos articles, appliquez des remises au comptoir et partagez un reçu propre sur WhatsApp."],
        ["Supérettes & Alimentation","Encaissez rapidement aux heures de pointe et repérez les produits à recommander avant la rupture."],
        ["Quincailleries & Dépôts","Pilotez un large catalogue, les ventes au détail et les crédits de vos clients habitués."],
        ["Gérants multi-boutiques","Créez un identifiant vendeur sans e-mail par employé et vérifiez l'écart de caisse de chaque boutique le soir."]
      ];
      return `<section class="landing-audience landing-section" id="pour-qui" aria-labelledby="audience-title"><header class="landing-section-head audience-head"><div class="landing-kicker">PENSÉ POUR LE TERRAIN</div><h2 id="audience-title">Conçu pour les commerces de proximité et les réseaux de boutiques.</h2></header><div class="audience-grid">${profiles.map(([title,description],index)=>`<article class="audience-card"><span class="audience-index">0${index+1}</span><h3>${title}</h3><p>${description}</p></article>`).join("")}</div></section>`;
    }
    function landingFaq(){
      const items=[
        ["Mes vendeurs ont-ils besoin d'une adresse e-mail pour utiliser Stokmo ?","Non. Vous créez directement un identifiant et un mot de passe pour chaque membre de votre équipe depuis votre espace. Votre vendeur se connecte uniquement à sa boutique pour enregistrer les ventes, sans avoir accès à vos marges ni à vos autres points de vente."],
        ["Comment Stokmo gère-t-il les paiements MTN MoMo, Moov Money et les espèces ?","Lorsqu'un client paie, le vendeur choisit simplement le mode de règlement utilisé (espèces, MTN MoMo, Moov Money, carte ou vente à crédit). Stokmo sépare automatiquement l'argent liquide attendu dans votre tiroir des montants encaissés sur mobile ou à crédit, afin de faciliter le contrôle le soir."],
        ["Comment fonctionne le suivi de la caisse du matin au soir ?","À l'ouverture, le vendeur indique le fond de caisse de départ. Tout au long de la journée, les ventes en espèces s'y ajoutent. À la fermeture, il saisit le montant réellement compté dans le tiroir : Stokmo calcule le montant attendu et vous signale immédiatement s'il y a un écart."],
        ["Puis-je noter les ventes à crédit d'un client habitué ?","Oui. En sélectionnant l'option Crédit client lors de la vente, le stock baisse immédiatement, le montant n'est pas compté à tort dans les espèces du tiroir, et la dette reste enregistrée sur la fiche du client jusqu'à son règlement."],
        ["Puis-je suivre plusieurs boutiques depuis un seul compte ?","Oui, dans la limite de votre formule : Solo comprend 1 boutique maximum, Croissance jusqu’à 5 boutiques et Réseau jusqu’à 10 boutiques. L’essai de 30 jours concerne uniquement la première boutique créée et ne recommence pas avec les suivantes. Chaque point de vente conserve son propre stock et sa propre caisse."],
        ["Le logiciel fonctionne-t-il sur téléphone et sur ordinateur ?","Oui. Stokmo s'utilise directement depuis le navigateur d'un smartphone, d'une tablette ou d'un ordinateur, sans installation compliquée ni formation préalable."],
        ["Combien coûte Stokmo après l’essai ?","Vous choisissez une formule mensuelle : Solo à 5 000 XOF, Croissance à 10 000 XOF ou Réseau à 20 000 XOF, avec les limites de boutiques et de codes employés indiquées dans les offres. L’essai gratuit de 30 jours commence à la création de la première boutique. Après expiration, l’espace est consultable en lecture seule jusqu’à un paiement confirmé."]
      ];
      return `<section class="landing-faq landing-section" id="faq" aria-labelledby="faq-title"><header class="landing-section-head faq-head"><div class="landing-kicker">QUESTIONS FRÉQUENTES</div><h2 id="faq-title">Tout ce qu'il faut savoir avant de commencer.</h2></header><div class="faq-list">${items.map(([question,answer],index)=>{const number=index+1;return `<article class="faq-item"><h3 class="faq-heading"><button class="faq-question" id="faq-question-${number}" type="button" aria-expanded="false" aria-controls="faq-answer-${number}"><span>${question}</span><span class="faq-icon" aria-hidden="true">+</span></button></h3><div class="faq-answer" id="faq-answer-${number}" role="region" aria-labelledby="faq-question-${number}" aria-hidden="true"><div class="faq-answer-inner"><p>${answer}</p></div></div></article>`}).join("")}</div></section>`;
    }
    function whatsappIcon(){
      return `<svg class="whatsapp-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11.5a8.1 8.1 0 0 1-12 7L4 19.5l1-3.4A8.1 8.1 0 1 1 20 11.5Z"/><path d="M9 8.4c.3-.4.7-.4.9 0l.7 1.2c.2.3.2.5 0 .8l-.5.5c.6 1.1 1.4 1.9 2.5 2.5l.5-.5c.2-.2.5-.2.8 0l1.2.7c.4.2.4.6 0 .9-.5.5-1.1.7-1.8.6-2.5-.4-5.3-3.2-5.7-5.7-.1-.7.1-1.3.6-1.8Z"/></svg>`;
    }
    function landingFaqContact(){
      return `<div class="faq-contact"><span>Vous avez une autre question ?</span><a href="https://wa.me/2290150387418?text=Bonjour%2C%20j%27ai%20une%20question%20concernant%20Stokmo" target="_blank" rel="noopener noreferrer">${whatsappIcon()}<span>Écrivez-nous directement sur WhatsApp</span></a></div>`;
    }
    function landingSupport(){
      return `<div class="footer-column footer-support"><strong>Support</strong><a href="https://wa.me/2290150387418?text=Bonjour%2C%20j%27ai%20une%20question%20concernant%20Stokmo" target="_blank" rel="noopener noreferrer">${whatsappIcon()}<span>WhatsApp</span></a><a href="tel:+2290150387418">Téléphone : +229 0150387418</a><a href="mailto:contact.stokmo@gmail.com">E-mail : contact.stokmo@gmail.com</a><span class="footer-hours">Horaires : Lun – Sam · 8h à 19h (Bénin)</span></div>`;
    }
    function landingFooter(){
      const startLabel=shop()?"Reprendre ma boutique":"Se connecter";
      const startAction="enter";
      return `<div class="landing-wrap"><div class="footer-main"><div class="footer-columns"><div class="footer-about-column"><a class="landing-footer-brand" href="#accueil" aria-label="Stokmo, accueil">stokmo</a><p class="footer-about">La caisse, le stock et les ventes de la boutique, réunis dans un outil simple à prendre en main.</p></div><div class="footer-column"><strong>Découvrir</strong><a href="#suivi">Fonctionnalités</a><a href="#usage">Comment ça marche</a><a href="#pour-qui">Pour qui ?</a><a href="#gratuit">Offres</a><a href="#faq">FAQ</a><a href="#conditions-utilisation" data-legal="terms">Conditions d’utilisation</a><a href="#politique-confidentialite" data-legal="privacy">Politique de confidentialité</a></div><div class="footer-column"><strong>Commencer</strong><a href="#accueil" data-start="${startAction}">${startLabel}</a><a href="#accueil" data-start="demo">Essayer la démo</a><a href="#accueil" data-start="setup">Créer un espace</a></div></div></div><div class="footer-bottom"><div class="landing-footer-inner"><span>© ${new Date().getFullYear()} Stokmo — essai 30 jours sur la première boutique.</span><span>La démo reste sur cet appareil et ne se synchronise pas automatiquement.</span></div></div></div>`;
    }
    function bindLanding(){
      document.querySelectorAll('input[name="public-plan"]').forEach(input=>input.onchange=()=>{
        landingSelectedPlanCode=input.value;
        storePlanSelection(landingSelectedPlanCode);
      });
      document.querySelectorAll('[data-start="enter"]').forEach(button=>button.onclick=e=>{
        e.preventDefault();
        if(shop()){db.currentShopId=shop().id;screen="app";view="dashboard";save()}
        else{cloudLoginMode="owner";cloudAuthMode="login";cloudSessionChecked=false;cloudNotice="";screen="cloud"}
        render();
      });
      document.querySelectorAll('[data-start="demo"]').forEach(button=>button.onclick=e=>{e.preventDefault();screen="onboarding";render()});
      document.querySelectorAll('[data-start="setup"]').forEach(button=>button.onclick=e=>{
        e.preventDefault();cloudLoginMode="owner";cloudAuthMode="signup";cloudNotice="";cloudSessionChecked=false;screen="cloud";render();
      });
      document.querySelectorAll(".public-plan-action").forEach(button=>button.onclick=()=>{
        landingSelectedPlanCode=button.dataset.planCode||landingSelectedPlanCode;
        storePlanSelection(landingSelectedPlanCode);
        const selectedInput=document.getElementById(`public-plan-${landingSelectedPlanCode}`);
        if(selectedInput)selectedInput.checked=true;
        cloudLoginMode="owner";cloudAuthMode="signup";cloudNotice="";cloudSessionChecked=false;screen="cloud";render();
      });
    }
    function onboarding(){
      return `<main class="onboard"><aside class="onboard-aside"><div class="brand"><div class="brand-mark">S.</div><div><div class="brand-name">Stokmo</div><div class="brand-caption">La boutique, bien tenue.</div></div></div><div class="onboard-copy"><div class="eyebrow">DÉMO SUR CET APPAREIL</div><h1>Voyez comment ça marche.</h1><p>Essayez la caisse avec des exemples, ou ouvrez une démo vide pour ajouter vos propres produits.</p></div><div class="onboard-note">Cette démonstration reste sur cet appareil.</div></aside><section class="onboard-main"><form id="shop-form" class="onboard-card"><button class="site-link" id="onboarding-back" type="button">← Retour à l’accueil</button><h2>Préparer la démo</h2><p>Ces choix servent seulement à personnaliser cette démonstration.</p><div class="onboard-account-note"><strong>Pas besoin de compte ici.</strong> Pour vous connecter et retrouver vos boutiques en ligne, utilisez « Connexion boutique » avec votre adresse e-mail et votre mot de passe.</div><div class="form-group"><label class="field-label" for="shop-name">Nom de la boutique</label><input required class="field" id="shop-name" placeholder="Ex. Boutique Aïcha"></div><div class="form-group"><label class="field-label" for="shop-sector">Activité</label><select class="field" id="shop-sector"><option>Cosmétiques & mèches</option><option>Téléphonie</option><option>Prêt-à-porter</option><option>Alimentation</option><option value="__other">Autre activité</option></select></div><div class="form-group" id="onboard-other-sector-wrap" hidden><label class="field-label" for="onboard-other-sector">Précisez votre activité</label><input class="field" id="onboard-other-sector" maxlength="80" placeholder="Ex. Quincaillerie"></div><div class="field-label" style="margin-top:18px">Choisissez ce que vous voulez découvrir</div><div class="radio-options"><label class="radio-card"><input type="radio" name="seed" value="demo" checked><span><strong>Tester avec des exemples</strong><small>Des données fictives, pour essayer les écrans avant de commencer.</small><span class="choice-details">8 produits (dont Perruque Brésilienne et iPhone 13), 7 ventes, 2 clients et une caisse ouverte avec 20 000 FCFA.</span></span></label><label class="radio-card"><input type="radio" name="seed" value="empty"><span><strong>Ouvrir une démo vide</strong><small>Aucune donnée fictive. Vous verrez un tableau de bord vide.</small><span class="choice-details">Ajoutez vos produits au catalogue, puis passez une vente pour voir les chiffres apparaître.</span></span></label></div><button class="btn btn-primary" type="submit" style="width:100%;margin-top:18px;padding:11px">Ouvrir la démo <span aria-hidden="true">→</span></button></form></section></main>`;
    }
    function teamView(){
      if(!cloudActiveShop||!isOwner())return `${pageHead("Équipe / Accès","La gestion de l’équipe est réservée au patron.")}`;
      const shopId=cloudActiveShop.id,loaded=cloudAccessLoadedForShop===shopId;
      const currentPlan=cloudSubscriptionPlans.find(plan=>plan.code===cloudSubscription?.plan_code);
      const employeeLimit=Number.isInteger(cloudSubscription?.max_employees_per_shop)
        ?cloudSubscription.max_employees_per_shop
        :currentPlan?.code==="solo"?2:null;
      const employeeCount=loaded?cloudEmployeeAccesses.length:null;
      const employeeLimitReached=Number.isInteger(employeeLimit)&&employeeCount!==null&&employeeCount>=employeeLimit;
      const employeeQuota=Number.isInteger(employeeLimit)
        ?`Accès employés pour la boutique active : ${employeeCount===null?"chargement…":`${employeeCount} / ${employeeLimit}`}.`
        :"Accès employés illimités pour cette boutique avec cette formule.";
      const createdCredential=cloudCreatedEmployeeCredential?.shopId===shopId?cloudCreatedEmployeeCredential:null;
      let accessList="";
      if(cloudAccessLoadingForShop===shopId){
        accessList='<p class="cloud-access-status" role="status"><span class="button-spinner" aria-hidden="true"></span>Chargement des accès employés…</p>';
      }else if(cloudAccessLoadErrorForShop===shopId){
        accessList='<p class="cloud-notice" role="alert">Les accès employés n’ont pas pu être chargés.</p><button class="cloud-link" id="cloud-access-retry" type="button">Réessayer</button>';
      }else if(loaded&&!cloudEmployeeAccesses.length){
        accessList='<p class="cloud-muted">Aucun accès employé n’est encore créé pour cette boutique.</p>';
      }else if(loaded){
        accessList=`<div class="cloud-employee-list">${cloudEmployeeAccesses.map(access=>{
          const accessId=escapeHtml(access.id),newPasswordId=`employee-new-password-${accessId}`,confirmPasswordId=`employee-confirm-password-${accessId}`;
          return `<article class="cloud-employee-card"><div class="cloud-employee-details"><strong>${escapeHtml(access.username)}</strong><span>${escapeHtml(access.shop_name||cloudActiveShop.name)} · Employé</span></div><div class="cloud-employee-actions"><button class="btn btn-sm" type="button" data-copy-employee="${escapeHtml(access.username)}">Copier l’identifiant</button><button class="btn btn-sm btn-danger" type="button" data-revoke-employee-access="${accessId}">Révoquer</button></div><details class="cloud-employee-reset"><summary>Réinitialiser le mot de passe</summary><p class="cloud-employee-reset-note">Le mot de passe actuel n’est pas récupérable. Enregistrer un nouveau mot de passe déconnectera l’employé de sa boutique.</p><form class="cloud-employee-reset-form" data-reset-employee-access="${accessId}"><div><label class="field-label" for="${newPasswordId}">Nouveau mot de passe</label><div class="password-field"><input class="field" id="${newPasswordId}" name="password" type="password" required minlength="8" maxlength="128" autocomplete="new-password"><button class="password-toggle" type="button" data-toggle-employee-password="${newPasswordId}" aria-label="Afficher le nouveau mot de passe" aria-pressed="false">Afficher</button></div></div><div><label class="field-label" for="${confirmPasswordId}">Confirmer le mot de passe</label><div class="password-field"><input class="field" id="${confirmPasswordId}" name="confirm_password" type="password" required minlength="8" maxlength="128" autocomplete="new-password"><button class="password-toggle" type="button" data-toggle-employee-password="${confirmPasswordId}" aria-label="Afficher la confirmation du mot de passe" aria-pressed="false">Afficher</button></div></div><button class="btn btn-sm btn-primary" type="submit">Enregistrer le nouveau mot de passe</button></form></details></article>`;
        }).join("")}</div>`;
      }
      return `${pageHead("Équipe / Accès","Créez un accès individuel pour chaque employé.")}<section class="card cloud-team-card"><section class="cloud-access-create-section"><h2>Créer un accès employé</h2><p class="cloud-muted">Cet accès est réservé à la boutique active « ${escapeHtml(cloudActiveShop.name)} ».</p><p class="cloud-access-quota">${escapeHtml(employeeQuota)}</p><form class="cloud-access-form" id="cloud-employee-access-form"><label class="field-label" for="cloud-access-username">Nom d’utilisateur</label><input class="field" id="cloud-access-username" name="username" required minlength="3" maxlength="32" pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,31}" autocomplete="off" placeholder="Ex. vendeur-calavi"><label class="field-label" for="cloud-access-password">Mot de passe</label><div class="password-field"><input class="field" id="cloud-access-password" name="password" type="password" minlength="8" maxlength="128" required autocomplete="new-password" placeholder="Minimum 8 caractères"><button class="password-toggle" id="cloud-access-password-toggle" type="button" aria-label="Afficher le mot de passe" aria-pressed="false">Afficher</button></div><div class="password-generate-row"><button class="password-generate" id="cloud-access-password-generate" type="button">Générer un mot de passe</button></div><button class="btn btn-primary" type="submit" ${employeeLimitReached?"disabled":""}>${employeeLimitReached?"Limite d’accès atteinte":"Créer l’accès"}</button></form></section><section class="cloud-employee-accesses"><h2>Accès employés</h2>${createdCredential?`<aside class="cloud-created-employee" role="status"><div><strong>Accès créé</strong><p>Copiez ces informations maintenant. Le mot de passe ne sera plus affiché après avoir quitté cet écran.</p></div><div class="cloud-created-employee-fields"><div><span>Identifiant</span><code>${escapeHtml(createdCredential.username)}</code></div><div><span>Mot de passe</span><code>${escapeHtml(createdCredential.password)}</code></div></div><div class="cloud-employee-actions"><button class="btn btn-sm" type="button" data-copy-created-credential="${escapeHtml(createdCredential.username)}">Copier l’identifiant</button><button class="btn btn-sm" type="button" data-copy-created-credential="${escapeHtml(createdCredential.password)}">Copier le mot de passe</button><button class="btn btn-sm" type="button" data-dismiss-created-credential>Masquer</button></div></aside>`:""}${accessList}</section></section>`;
    }
    const navItems=[["dashboard","Tableau de bord","grid"],["pos","Caisse / Nouvelle vente","cart"],["products","Produits","box"],["purchases","Achats & fournisseurs","truck"],["cash","Gestion de caisse","cash"],["reports","Clients & rapports","chart"],["team","Équipe / Accès","users"]];
    function layout(){
      const currentShop=shop(),cloudEmployee=!!cloudActiveShop&&!isOwner();
      const visibleNav=navItems.filter(([id])=>id==="team"?!!cloudActiveShop&&isOwner():isOwner()||["dashboard","pos","products","cash","reports"].includes(id));
      const shopControl=`<button class="shop-switch" id="shop-switch" ${cloudEmployee?"disabled":""}><span><span class="shop-dot"></span><strong style="font-size:11px">${escapeHtml(currentShop.name)}</strong><small style="display:block;margin:4px 0 0 16px;color:#969790;font-size:10px">${escapeHtml(currentShop.sector)}</small></span>${cloudEmployee?"":'<span style="color:#aaa">⌄</span>'}</button>`;
      const roleControl=cloudActiveShop?"":`<div class="role-wrap"><div class="role-label">Mode d’accès</div><select class="role-select" id="role-select"><option value="owner" ${isOwner()?"selected":""}>Patron · accès complet</option><option value="seller" ${!isOwner()?"selected":""}>Vendeur · caisse seulement</option></select></div>`;
      const signOutButton=cloudActiveShop?'<button class="btn btn-sm" id="app-signout" type="button">Se déconnecter</button>':"";
      return `<div class="app-shell"><aside class="sidebar" id="sidebar"><div class="sidebar-scroll">
        <button class="brand brand-home" id="brand-home" type="button" aria-label="${cloudActiveShop?"Actualiser le tableau de bord":"Retour à l’accueil Stokmo"}"><span class="brand-mark">S.</span><span><span class="brand-name" style="display:block">Stokmo</span><span class="brand-caption">La boutique, bien tenue.</span></span></button>
        ${shopControl}${cloudActiveShop&&isOwner()?`<button class="nav-item cloud-shop-list-link" id="cloud-shop-list">${icon("grid")}<span>Mes boutiques</span></button>`:""}
        <div class="nav-section"><div class="nav-label">Votre boutique</div><nav class="nav">${visibleNav.map(([id,label,ico])=>`<button class="nav-item ${view===id?"active":""}" data-view="${id}">${icon(ico)}<span>${label}</span></button>`).join("")}</nav></div>
        ${cloudActiveShop&&isOwner()?'<button class="cloud-subscription-card" id="cloud-subscription-manage" type="button"><span class="cloud-subscription-copy"><strong>Offre &amp; abonnement</strong><small>Formule, échéance et paiements</small></span><span class="cloud-subscription-arrow" aria-hidden="true">→</span></button>':""}
        <div class="sidebar-bottom">${cloudActiveShop?"":'<button class="site-link sidebar-site-link" id="site-home">← Retour au site principal</button>'}<div class="side-note">Les ventes du jour et le stock sont à portée de main.</div><nav class="sidebar-legal-links" aria-label="Informations légales"><a href="#conditions-utilisation" data-legal="terms">Conditions d’utilisation</a><a href="#politique-confidentialite" data-legal="privacy">Confidentialité</a></nav>${roleControl}</div>
      </div></aside><main class="main"><header class="topbar"><div style="display:flex;align-items:center;gap:12px"><button class="mobile-menu" id="mobile-menu" aria-label="Ouvrir le menu">☰</button><div class="crumb">${escapeHtml(currentShop.name)} <span style="padding:0 5px;color:#c3c1ba">/</span> <strong>${navItems.find(n=>n[0]===view)?.[1]||"Tableau de bord"}</strong></div></div><div class="top-right"><span class="today">${new Date().toLocaleDateString("fr-FR",{weekday:"long",day:"numeric",month:"long"})}</span>${signOutButton}<div class="avatar" title="${escapeHtml(user().name)}">${escapeHtml((user().name||"S").split(/\s+/).map(x=>x[0]).slice(0,2).join("").toUpperCase())}</div></div></header><div class="content" id="view"></div></main></div>`;
    }
    function pageHead(title,sub,action=""){return `<div class="page-head"><div><div class="eyebrow">${new Date().toLocaleDateString("fr-FR",{weekday:"long",day:"numeric",month:"long"})}</div><h1 class="page-title">${title}</h1><p class="page-subtitle">${sub}</p></div>${action}</div>`}
    function daySales(){const key=todayISO();return sales().filter(s=>dateKey(s.date)===key)}
    function activeRegister(){return registers().find(r=>r.status==="open")}
    function registerSalesFor(register){
      const start=new Date(register.openedAt).getTime(),end=register.closedAt?new Date(register.closedAt).getTime():Date.now();
      return sales().filter(sale=>{const time=new Date(sale.date).getTime();return time>=start&&time<=end});
    }
    async function loadCashSummary(force=false){
      const shopId=cloudActiveShop?.id;
      if(!shopId||cloudCashSummaryLoadingForShop===shopId||(!force&&(cloudCashSummaryLoadedForShop===shopId||cloudCashSummaryErrorForShop===shopId)))return;
      cloudCashSummaryLoadingForShop=shopId;cloudCashSummaryErrorForShop="";
      if(view==="cash")render();
      try{
        const {data,error}=await supabaseClient.rpc("get_open_cash_register_summary",{p_shop_id:shopId});
        if(error)throw error;
        if(cloudActiveShop?.id===shopId){
          cloudCashSummary=Array.isArray(data)&&data.length?data[0]:null;
          cloudCashSummaryLoadedForShop=shopId;
        }
      }catch(error){
        if(cloudActiveShop?.id===shopId){cloudCashSummary=null;cloudCashSummaryLoadedForShop="";cloudCashSummaryErrorForShop=shopId}
      }finally{
        if(cloudCashSummaryLoadingForShop===shopId)cloudCashSummaryLoadingForShop="";
        if(view==="cash"&&cloudActiveShop?.id===shopId)render();
      }
    }
    function cashHistoryPanel(){
      if(!isOwner()||!cloudActiveShop)return "";
      const rows=cloudCashHistoryLoadedForShop===cloudActiveShop.id?cloudCashHistory:[];
      let content="";
      if(cloudCashHistoryLoadingForShop===cloudActiveShop.id)content='<div class="cash-history-status"><span class="cash-spinner" aria-hidden="true"></span>Chargement de l’historique…</div>';
      else if(cloudCashHistoryErrorForShop===cloudActiveShop.id)content='<div class="cash-history-status" role="alert">L’historique des caisses n’a pas pu être chargé. <button class="btn btn-sm" id="cash-history-retry" type="button">Réessayer</button></div>';
      else content=`<div class="table-scroll"><table><thead><tr><th>Date</th><th>Ouvert par</th><th>Fond de départ</th><th>Espèces</th><th>MTN MoMo</th><th>Moov Money</th><th>Celtiis</th><th>Montant compté</th><th>Écart</th><th>Fermé par</th></tr></thead><tbody>${rows.length?rows.map(row=>{
        const difference=Number(row.difference_amount||0),differenceClass=difference===0?"cash-difference-even":difference<0?"cash-difference-short":"cash-difference-surplus";
        const differenceLabel=row.status==="open"?"En cours":money(difference);
        return `<tr><td>${dateLabel(row.opened_at)}<div class="cash-history-time">${new Date(row.opened_at).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"})}</div></td><td>${escapeHtml(row.opened_by_name||"—")}</td><td class="num">${money(row.opening_amount)}</td><td class="num">${money(row.cash_sales)}</td><td class="num">${money(row.mtn_momo_sales)}</td><td class="num">${money(row.moov_money_sales)}</td><td class="num">${money(row.celtiis_sales)}</td><td class="num">${row.counted_amount==null?"En cours":money(row.counted_amount)}</td><td class="num ${row.status==="open"?"":differenceClass}">${differenceLabel}</td><td>${escapeHtml(row.closed_by_name||"—")}</td></tr>`;
      }).join(""):`<tr><td colspan="10"><div class="empty">Aucune journée de caisse enregistrée pour le moment.</div></td></tr>`}</tbody></table></div>`;
      return `<article class="card table-card cash-history-card"><div class="section-card"><div class="section-heading"><div><h2>Historique des journées de caisse</h2><span class="section-caption">Ouvertures, encaissements et clôtures</span></div><button class="btn btn-sm" id="cash-history-refresh" type="button">Actualiser</button></div></div>${content}</article>`;
    }
    async function loadCashHistory(force=false){
      const shopId=cloudActiveShop?.id;
      if(!shopId||!isOwner()||cloudCashHistoryLoadingForShop===shopId||(!force&&(cloudCashHistoryLoadedForShop===shopId||cloudCashHistoryErrorForShop===shopId)))return;
      cloudCashHistoryLoadingForShop=shopId;cloudCashHistoryErrorForShop="";
      if(view==="cash")render();
      try{
        const history=await loadAllPages(
          ()=>supabaseClient.rpc("list_cash_register_history",{p_shop_id:shopId}),
          "l’historique de caisse"
        );
        if(cloudActiveShop?.id===shopId){cloudCashHistory=history;cloudCashHistoryLoadedForShop=shopId}
      }catch(error){
        if(cloudActiveShop?.id===shopId)cloudCashHistoryErrorForShop=shopId;
      }finally{
        if(cloudCashHistoryLoadingForShop===shopId)cloudCashHistoryLoadingForShop="";
        if(view==="cash"&&cloudActiveShop?.id===shopId)render();
      }
    }
    function stopCloudShopRealtime(){
      if(cloudRealtimePollTimer)window.clearInterval(cloudRealtimePollTimer);
      if(cloudRealtimeRefreshTimer)window.clearTimeout(cloudRealtimeRefreshTimer);
      if(cloudShopRealtimeChannel)supabaseClient?.removeChannel(cloudShopRealtimeChannel);
      cloudRealtimePollTimer=null;cloudRealtimeRefreshTimer=null;cloudShopRealtimeChannel=null;
      cloudRealtimeRefreshInProgress=false;cloudRealtimeRefreshShopId="";cloudRealtimeRefreshPending=false;
    }
    function startCloudShopPolling(shopId){
      if(cloudRealtimePollTimer)return;
      cloudRealtimePollTimer=window.setInterval(()=>{
        if(cloudActiveShop?.id===shopId&&document.visibilityState!=="hidden")queueCloudWorkspaceRefresh(shopId);
      },15000);
    }
    function queueCloudWorkspaceRefresh(shopId){
      if(cloudActiveShop?.id!==shopId)return;
      if(cloudRealtimeRefreshTimer)window.clearTimeout(cloudRealtimeRefreshTimer);
      cloudRealtimeRefreshTimer=window.setTimeout(()=>refreshCloudWorkspaceFromRealtime(shopId),180);
    }
    function capturePosFormState(){
      if(view!=="pos")return null;
      const value=id=>document.getElementById(id)?.value??"";
      const active=document.activeElement,focusId=active?.id||"";
      return{
        discount:value("discount"),payment:value("payment"),customer:value("customer"),received:value("received"),
        newCustomerName:value("new-customer-name"),newCustomerPhone:value("new-customer-phone"),
        newCustomerVisible:document.getElementById("new-customer-fields")?.style.display==="block",
        focusId,selectionStart:typeof active?.selectionStart==="number"?active.selectionStart:null
      };
    }
    function restorePosFormState(state){
      if(!state)return;
      for(const [id,value] of [["discount",state.discount],["payment",state.payment],["customer",state.customer],["received",state.received],["new-customer-name",state.newCustomerName],["new-customer-phone",state.newCustomerPhone]]){
        const field=document.getElementById(id);if(field)field.value=value;
      }
      const newCustomerFields=document.getElementById("new-customer-fields");
      if(newCustomerFields)newCustomerFields.style.display=state.newCustomerVisible?"block":"none";
      document.getElementById("discount")?.dispatchEvent(new Event("input",{bubbles:true}));
      const focused=document.getElementById(state.focusId);
      if(focused){
        focused.focus();
        if(state.selectionStart!==null&&typeof focused.setSelectionRange==="function")focused.setSelectionRange(state.selectionStart,state.selectionStart);
      }
    }
    async function refreshCloudWorkspaceFromRealtime(shopId){
      if(cloudActiveShop?.id!==shopId)return;
      if(cloudLoading){cloudRealtimeRefreshPending=true;return}
      if(cloudRealtimeRefreshInProgress){
        if(cloudRealtimeRefreshShopId===shopId)cloudRealtimeRefreshPending=true;
        return;
      }
      cloudRealtimeRefreshInProgress=true;
      cloudRealtimeRefreshShopId=shopId;
      try{
        await refreshCloudWorkspace(shopId,cloudActiveRole);
        if(cloudActiveShop?.id!==shopId)return;
        if(view==="cash"){
          await loadCashSummary(true);
          if(isOwner())await loadCashHistory(true);
        }else{
          cloudCashSummaryLoadedForShop="";
          if(isOwner())cloudCashHistoryLoadedForShop="";
        }
        if(cloudActiveShop?.id!==shopId)return;
        const posState=capturePosFormState(),main=document.querySelector(".main"),scrollTop=main?.scrollTop||0;
        render();
        restorePosFormState(posState);
        const nextMain=document.querySelector(".main");if(nextMain)nextMain.scrollTop=scrollTop;
      }catch(error){
        if(view==="cash"||view==="pos")toast("Les données de la boutique n’ont pas pu être actualisées. Réessayez.");
      }finally{
        if(cloudRealtimeRefreshShopId===shopId){
          cloudRealtimeRefreshInProgress=false;cloudRealtimeRefreshShopId="";
        }
        if(cloudRealtimeRefreshShopId===""&&cloudRealtimeRefreshPending&&cloudActiveShop?.id===shopId){
          cloudRealtimeRefreshPending=false;
          queueCloudWorkspaceRefresh(shopId);
        }
      }
    }
    function startCloudShopRealtime(shopId){
      stopCloudShopRealtime();
      if(!supabaseClient?.channel){startCloudShopPolling(shopId);return}
      const tables=["products","sales","sale_items","customers","suppliers","purchase_orders","purchase_items","cash_registers","cash_register_sync_state"];
      let channel=supabaseClient.channel(`shop-sync-${shopId}`);
      for(const table of tables){
        channel=channel.on("postgres_changes",{event:"*",schema:"public",table},payload=>{
          const changedShopId=payload.new?.shop_id||payload.old?.shop_id;
          if(changedShopId===shopId)queueCloudWorkspaceRefresh(shopId);
        });
      }
      cloudShopRealtimeChannel=channel.subscribe((status,error)=>{
        if(status==="SUBSCRIBED"){
          if(cloudRealtimePollTimer)window.clearInterval(cloudRealtimePollTimer);
          cloudRealtimePollTimer=null;
        }else if(["CHANNEL_ERROR","TIMED_OUT","CLOSED"].includes(status)){
          startCloudShopPolling(shopId);
        }
      });
    }
    function dashboardView(){
      const ds=daySales(),revenue=ds.reduce((a,s)=>a+s.total,0),profit=ds.reduce((a,s)=>a+s.items.reduce((z,i)=>z+(i.price-i.cost)*i.qty,0)-s.discount,0),alerts=products().filter(p=>p.stock<=p.threshold).sort((a,b)=>a.stock-b.stock);
      const greetingName=cloudActiveShop?.name||user().name.split(" ")[0];
      return `${pageHead(`Bonjour, ${escapeHtml(greetingName)}`,"Voici les chiffres de la boutique aujourd’hui.",`<button class="btn btn-primary" data-goto="pos">＋ Nouvelle vente</button>`)}<section class="kpi-grid"><article class="card kpi"><div class="kpi-label"><span class="kpi-icon">↗</span> Chiffre d’affaires du jour</div><div class="kpi-value num">${money(revenue)}</div><div class="kpi-meta">${ds.length} vente${ds.length===1?"":"s"} aujourd’hui</div></article>${isOwner()?`<article class="card kpi"><div class="kpi-label"><span class="kpi-icon">＋</span> Bénéfice net du jour</div><div class="kpi-value num">${money(profit)}</div><div class="kpi-meta good">Sur les ventes enregistrées</div></article>`:""}<article class="card kpi"><div class="kpi-label"><span class="kpi-icon">▤</span> Ventes du jour</div><div class="kpi-value num">${ds.length}</div><div class="kpi-meta">Ticket moyen ${money(ds.length?revenue/ds.length:0)}</div></article><article class="card kpi"><div class="kpi-label"><span class="kpi-icon">!</span> Produits à surveiller</div><div class="kpi-value num">${alerts.length}</div><div class="kpi-meta">${alerts.filter(p=>p.stock===0).length} en rupture</div></article></section><section class="dashboard-grid"><article class="card section-card"><div class="section-heading"><h2>Ventes de la semaine</h2><span class="section-caption">7 derniers jours · FCFA</span></div><div class="chart-wrap"><canvas id="sales-chart" aria-label="Ventes des sept derniers jours"></canvas></div></article><article class="card section-card"><div class="section-heading"><h2>À réapprovisionner</h2><button class="btn btn-sm" data-goto="products">Voir le stock</button></div><div class="alert-list">${alerts.length?alerts.slice(0,5).map(p=>`<div class="alert-row ${p.stock>0?"low":""}"><div><div class="alert-name">${escapeHtml(p.name)}</div><div class="alert-code">${escapeHtml(p.code)}</div></div><div class="alert-qty">${p.stock===0?"Rupture":`${p.stock} restant${p.stock>1?"s":""}`}</div></div>`).join(""):`<div class="empty">Aucun produit à réapprovisionner.</div>`}</div></article></section><article class="card table-card"><div class="section-card"><div class="section-heading"><h2>Dernières ventes</h2><button class="btn btn-sm" data-goto="reports">Toutes les ventes</button></div></div>${salesTable(sales().slice().sort((a,b)=>b.date.localeCompare(a.date)).slice(0,5),false)}</article>`;
    }
    function salesTable(rows,withProfit){return `<div class="table-scroll"><table><thead><tr><th>Ticket</th><th>Heure / date</th><th>Vendeur</th><th>Client</th><th>Paiement</th><th>Total</th>${withProfit&&isOwner()?'<th>Bénéfice</th>':""}</tr></thead><tbody>${rows.length?rows.map(s=>`<tr><td><strong>${escapeHtml(s.number)}</strong></td><td>${dateLabel(s.date)}</td><td>${escapeHtml(s.seller||"—")}</td><td>${escapeHtml(s.customerName||"Client comptoir")}</td><td>${escapeHtml(s.payment)}</td><td class="num">${money(s.total)}</td>${withProfit&&isOwner()?`<td class="num" style="color:#168b40">${money(s.items.reduce((a,i)=>a+(i.price-i.cost)*i.qty,0)-s.discount)}</td>`:""}</tr>`).join(""):`<tr><td colspan="${withProfit&&isOwner()?7:6}"><div class="empty">Aucune vente enregistrée pour le moment.</div></td></tr>`}</tbody></table></div>`}
    function posView(){
      const available=products().filter(p=>p.stock>0&&(!posQuery||`${p.name} ${p.code}`.toLowerCase().includes(posQuery.toLowerCase())));
      const pending=cloudActiveShop?readPendingCloudSale(cloudActiveShop.id):null,readOnly=currentCloudShopReadOnly(),locked=!!pending||readOnly;
      const recoveryError=pendingSaleStorageErrorShopId===cloudActiveShop?.id?`<div class="pos-warning" role="alert">${escapeHtml(pendingSaleStorageError)}</div>`:"";
      const pendingNotice=pending?'<div class="pos-warning" role="alert">La réponse de la dernière vente n’a pas été confirmée. Réessayez pour vérifier son résultat sans créer de doublon.</div>':"";
      const readOnlyNotice=readOnly?'<div class="pos-warning" role="alert">Cette boutique est en lecture seule. Réactivez votre formule pour enregistrer de nouvelles ventes.</div>':"";
      const cashNotice=cashOpenPrompt&&!activeRegister()?'<div class="pos-warning" id="cash-open-warning" role="alert">La caisse est fermée. Ouvrez-la avant de valider un paiement en espèces. <button class="btn btn-sm" id="open-cash-from-pos" type="button">Ouvrir la caisse</button></div>':"";
      return `${pageHead("Caisse","Choisissez les articles, vérifiez le ticket, puis encaissez.")}${recoveryError}${readOnlyNotice}${pendingNotice}${cashNotice}<div class="pos-layout"><section class="card section-card"><div class="toolbar"><input id="pos-search" class="search" value="${escapeHtml(posQuery)}" placeholder="Chercher un produit ou un code…" autocomplete="off" ${pending?"disabled":""}></div><div class="product-grid">${available.length?available.map(p=>`<button class="product-pick" data-add="${escapeHtml(p.id)}" ${locked?"disabled":""}><div class="pick-top"><span class="pick-icon">${escapeHtml(p.code.split("-")[0])}</span><span class="pick-stock">${p.stock} en stock</span></div><div><div class="pick-name">${escapeHtml(p.name)}</div><div class="pick-price num">${money(p.price)}</div></div></button>`).join(""):`<div class="empty" style="grid-column:1/-1">Aucun produit disponible avec cette recherche.</div>`}</div></section><section class="card ticket"><div class="ticket-body"><div style="display:flex;justify-content:space-between;align-items:center"><h2 class="ticket-title">Ticket en cours</h2><span class="ticket-count" id="ticket-count">${cart.reduce((a,i)=>a+i.qty,0)} article(s)</span></div><div class="ticket-items" id="ticket-items">${ticketLines()}</div><div class="field-row"><div class="form-group"><label class="field-label" for="discount">Remise (FCFA)</label><input id="discount" class="field num" type="number" min="0" step="100" value="0" ${locked?"disabled":""}></div><div class="form-group"><label class="field-label" for="payment">Paiement</label><select id="payment" class="field" ${locked?"disabled":""}><option>Espèces / Cash</option><option>MTN MoMo</option><option>Moov Money</option><option>Celtiis</option><option>Carte</option><option>Crédit client</option></select></div></div><div class="form-group"><label class="field-label" for="customer">Client (facultatif)</label><select id="customer" class="field" ${locked?"disabled":""}><option value="">Client comptoir</option>${customers().map(c=>`<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}${c.phone?` · ${escapeHtml(c.phone)}`:""}</option>`).join("")}<option value="__new">＋ Ajouter un client</option></select></div><div id="new-customer-fields" style="display:none"><div class="field-row"><div class="form-group"><label class="field-label" for="new-customer-name">Nom</label><input class="field" id="new-customer-name" placeholder="Nom du client" ${locked?"disabled":""}></div><div class="form-group"><label class="field-label" for="new-customer-phone">Téléphone WhatsApp</label><input class="field" id="new-customer-phone" placeholder="229…" ${locked?"disabled":""}></div></div></div><div class="form-group"><label class="field-label" for="received">Montant reçu du client</label><input id="received" class="field num" type="number" min="0" step="500" placeholder="Saisir le montant reçu" ${locked?"disabled":""}></div><div class="change-box"><span>Monnaie à rendre</span><strong class="num" id="change-value">0 FCFA</strong></div><div class="ticket-total"><span>Total à payer</span><strong class="num" id="ticket-total">${money(0)}</strong></div><button class="btn btn-primary ticket-submit" id="checkout" ${locked?"disabled":""}>${pending?"Réessayer l’enregistrement":readOnly?"Réactiver la formule":"Valider la vente"}</button></div></section></div>`;
    }
    function ticketLines(){if(!cart.length)return `<div class="empty">Touchez un produit pour l’ajouter au ticket.</div>`;const locked=!!(cloudActiveShop&&readPendingCloudSale(cloudActiveShop.id))||currentCloudShopReadOnly();return cart.map(i=>{const p=products().find(x=>x.id===i.productId);return `<div class="ticket-line"><div><div class="line-name">${escapeHtml(p?.name||i.name)}</div><div class="line-detail">${money(p?.price||i.price)} · ${money((p?.price||i.price)*i.qty)}</div></div><div class="qty-control"><button data-qty="${escapeHtml(i.productId)}" data-delta="-1" aria-label="Retirer une unité" ${locked?"disabled":""}>−</button><span>${i.qty}</span><button data-qty="${escapeHtml(i.productId)}" data-delta="1" aria-label="Ajouter une unité" ${locked?"disabled":""}>+</button></div></div>`}).join("")}
    function productsView(){
      const archived=productFilter==="Archivés";
      const list=allProducts().filter(p=>{
        const q=productQuery.toLowerCase(),search=!q||`${p.name} ${p.code} ${p.category}`.toLowerCase().includes(q);
        const active=p.active!==false,status=statusOf(p);
        const statusMatch=productFilter==="Tous"||productFilter==="Archivés"
          ?true:productFilter===status;
        return search&&statusMatch&&(archived?!active:active);
      });
      return `${pageHead("Produits","Les références, les prix et les quantités disponibles.",isOwner()?`<button class="btn btn-primary" data-action="add-product">＋ Ajouter un produit</button>`:"")}<div class="filters">${["Tous","En stock","Stock bas","Rupture","Archivés"].map(f=>`<button class="filter ${productFilter===f?"active":""}" data-filter="${f}">${f}${f==="Tous"?` (${products().length})`:f==="Archivés"?` (${allProducts().filter(p=>p.active===false).length})`:""}</button>`).join("")}</div><div class="table-top"><div class="toolbar"><input id="product-search" class="search" placeholder="Nom, code ou catégorie…" value="${escapeHtml(productQuery)}"></div><span class="section-caption">${list.length} référence${list.length===1?"":"s"}</span></div><article class="card table-card"><div class="table-scroll"><table><thead><tr><th>Produit</th><th>Code</th>${isOwner()?"<th>Prix d’achat</th>":""}<th>Prix de vente</th><th>Stock actuel</th><th>Seuil</th><th>État</th>${isOwner()?"<th>Actions</th>":""}</tr></thead><tbody>${list.length?list.map(p=>`<tr class="${p.active!==false&&p.stock>0&&p.stock<=p.threshold?"low-row":""}"><td><div class="product-cell"><span class="product-stamp">${escapeHtml(p.code.split("-")[0])}</span><div><div class="prod-name">${escapeHtml(p.name)}</div><div class="prod-category">${escapeHtml(p.category)}</div></div></div></td><td>${escapeHtml(p.code)}</td>${isOwner()?`<td class="num">${money(p.cost)}</td>`:""}<td class="num">${money(p.price)}</td><td class="num"><strong>${p.stock}</strong></td><td class="num">${p.threshold}</td><td>${p.active===false?'<span class="badge badge-neutral">Archivé</span>':statusBadge(p)}</td>${isOwner()?`<td class="product-actions"><button class="btn btn-sm" data-edit-product="${escapeHtml(p.id)}">Modifier</button><button class="btn btn-sm ${p.active===false?"":"btn-danger"}" data-toggle-product-active="${escapeHtml(p.id)}">${p.active===false?"Réactiver":"Archiver"}</button></td>`:""}</tr>`).join(""):`<tr><td colspan="8"><div class="empty">Aucun produit ne correspond. Ajoutez une référence pour commencer.</div></td></tr>`}</tbody></table></div></article>`;
    }
    function purchasesView(){return `${pageHead("Achats & fournisseurs","Enregistrez un arrivage pour remettre le stock à jour.",isOwner()?`<button class="btn btn-primary" data-action="purchase">＋ Enregistrer un arrivage</button>`:"")}<div class="split-layout"><article class="card table-card"><div class="section-card"><div class="section-heading"><h2>Arrivages récents</h2><span class="section-caption">Dernières entrées en stock</span></div></div><div class="table-scroll"><table><thead><tr><th>Date</th><th>Fournisseur</th><th>Produit</th><th>Quantité</th>${isOwner()?"<th>Prix d’achat unitaire</th>":""}</tr></thead><tbody>${(db.purchases||[]).filter(x=>x.shopId===shop().id).sort((a,b)=>b.date.localeCompare(a.date)).slice(0,30).map(a=>`<tr><td>${dateLabel(a.date)}</td><td>${escapeHtml(a.supplierName)}</td><td>${escapeHtml(a.productName)}</td><td>+${a.qty}</td>${isOwner()?`<td class="num">${money(a.cost)}</td>`:""}</tr>`).join("")||`<tr><td colspan="5"><div class="empty">Aucun arrivage saisi pour le moment.</div></td></tr>`}</tbody></table></div></article><article class="card summary-card"><div class="section-heading"><h2>Fournisseurs</h2></div>${db.suppliers.filter(s=>s.shopId===shop().id).map(s=>`<div class="summary-row"><span>${escapeHtml(s.name)}</span><strong>${escapeHtml(s.phone||"")}</strong></div>`).join("")||`<div class="empty">Les fournisseurs ajoutés à un arrivage apparaîtront ici.</div>`}<div class="divider"></div><div style="font-size:10px;color:#898b85;line-height:1.6">Un arrivage augmente automatiquement le stock de la référence. Le coût d’achat est visible par le patron uniquement.</div></article></div>`}
    function cashView(){
      const r=activeRegister(),hasCloudSummary=!!cloudActiveShop&&!!r&&cloudCashSummaryLoadedForShop===cloudActiveShop.id&&cloudCashSummary?.id===r.id;
      const ds=cloudActiveShop?(r?[]:daySales()):r?registerSalesFor(r):daySales(),byPay={};
      ds.forEach(sale=>byPay[sale.payment]=(byPay[sale.payment]||0)+sale.total);
      const paymentLabels=["Espèces / Cash","MTN MoMo","Moov Money","Celtiis","Carte","Crédit client"];
      if(hasCloudSummary){
        byPay["Espèces / Cash"]=Number(cloudCashSummary.cash_sales)||0;
        byPay["MTN MoMo"]=Number(cloudCashSummary.mtn_momo_sales)||0;
        byPay["Moov Money"]=Number(cloudCashSummary.moov_money_sales)||0;
        byPay.Celtiis=Number(cloudCashSummary.celtiis_sales)||0;
        byPay.Carte=Number(cloudCashSummary.card_sales)||0;
        byPay["Crédit client"]=Number(cloudCashSummary.customer_credit_sales)||0;
      }
      const cashTotal=Number(byPay["Espèces / Cash"])||0;
      const theory=hasCloudSummary?Number(cloudCashSummary.expected_cash)||0:(r?.opening||0)+cashTotal;
      const countValue=r?(cashCountDraftRegisterId===r.id?cashCountDraft:r.counted??""):"";
      const countNumber=countValue===""?null:Number(countValue);
      const difference=countNumber===null?null:countNumber-theory;
      const actionForm=r
        ?`<div class="divider"></div><div class="field-row"><div class="form-group"><label class="field-label" for="counted">Montant réel compté</label><input id="counted" class="field num" type="number" min="0" step="500" placeholder="Ex. 54 000" value="${countValue}"></div><div class="form-group"><label class="field-label">Écart de caisse</label><div class="field num" id="cash-gap" style="background:#fbfaf8;color:${difference===null?"":difference===0?"#168b40":difference<0?"#d93838":"#d97706"}">${difference===null?"À saisir":money(difference)}</div></div></div><button class="btn btn-primary" id="close-register" ${cloudActiveShop&&!hasCloudSummary?"disabled":""}>Clôturer la caisse</button>`
        :`<div class="divider"></div><div class="form-group" style="max-width:320px"><label class="field-label" for="opening-fund">Fond de caisse au démarrage</label><input id="opening-fund" type="number" class="field num" value="20000" min="0" step="500"></div><button class="btn btn-primary" id="open-register">Ouvrir la caisse</button>`;
      const refreshAction=cloudActiveShop?'<button class="btn btn-sm" id="cash-summary-refresh" type="button">Actualiser</button>':"";
      const summaryNotice=cloudCashSummaryErrorForShop===cloudActiveShop?.id
        ?'<div class="cash-history-status cash-summary-notice" role="alert">Les montants de caisse n’ont pas pu être actualisés. <button class="btn btn-sm" id="cash-summary-retry" type="button">Réessayer</button></div>'
        :cloudCashSummaryLoadingForShop===cloudActiveShop?.id
          ?'<div class="cash-history-status cash-summary-notice"><span class="cash-spinner" aria-hidden="true"></span>Actualisation des montants…</div>'
          :"";
      const actionNotice=cashActionNotice?`<div class="cash-action-notice ${cashActionNoticeType==="error"?"error":""}" role="${cashActionNoticeType==="error"?"alert":"status"}">${escapeHtml(cashActionNotice)}</div>`:"";
      return `${pageHead("Gestion de caisse","Ouvrez la caisse au début du service et clôturez-la après le comptage.",refreshAction)}${actionNotice}${summaryNotice}<div class="stat-grid"><article class="card stat-tile"><div class="kpi-label">État de la caisse</div><div class="kpi-value">${r?'<span class="badge badge-green">Ouverte</span>':'<span class="badge badge-neutral">Fermée</span>'}</div><div class="kpi-meta">${r?`Depuis ${new Date(r.openedAt).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"})}`:"Prête pour une nouvelle ouverture"}</div></article><article class="card stat-tile"><div class="kpi-label">Fond de caisse</div><div class="kpi-value num">${money(r?.opening||0)}</div><div class="kpi-meta">Montant mis dans le tiroir au départ</div></article><article class="card stat-tile"><div class="kpi-label">Espèces attendues</div><div class="kpi-value num">${money(r?theory:0)}</div><div class="kpi-meta">Fond de caisse + ventes en espèces</div></article></div><div class="split-layout"><article class="card section-card"><div class="section-heading"><div><h2>${r?"Encaissements de la caisse":"Encaissements du jour"}</h2><span class="section-caption">Montants par moyen de paiement</span></div></div>${paymentLabels.map(label=>`<div class="summary-row"><span>${label}</span><strong class="num">${money(byPay[label]||0)}</strong></div>`).join("")}${actionForm}</article><article class="card summary-card"><div class="section-heading"><h2>Montant à trouver</h2></div><p class="cash-help">Le montant attendu additionne le fond de départ et les ventes payées en espèces. MTN MoMo, Moov Money, Celtiis et les paiements par carte restent suivis séparément.</p><div class="summary-row"><span>Fond de départ</span><strong>${money(r?.opening||0)}</strong></div><div class="summary-row"><span>Ventes en espèces</span><strong>${money(cashTotal)}</strong></div><div class="summary-row"><span>À trouver dans le tiroir</span><strong>${money(r?theory:0)}</strong></div></article></div>${cashHistoryPanel()}`;
    }
    function reportsView(){const all=sales().slice().sort((a,b)=>b.date.localeCompare(a.date)),customerStats=customers().map(c=>({c,total:all.filter(s=>s.customerId===c.id).reduce((a,s)=>a+s.total,0),count:all.filter(s=>s.customerId===c.id).length})).sort((a,b)=>b.total-a.total);if(!isOwner())return `${pageHead("Clients","Retrouvez les coordonnées des clients de la boutique.")}<article class="card table-card"><div class="section-card"><div class="section-heading"><h2>Répertoire clients</h2><span class="section-caption">${customers().length} client${customers().length===1?"":"s"}</span></div></div><div class="table-scroll"><table><thead><tr><th>Nom</th><th>Téléphone</th></tr></thead><tbody>${customers().length?customers().map(c=>`<tr><td><strong>${escapeHtml(c.name)}</strong></td><td>${escapeHtml(c.phone||"—")}</td></tr>`).join(""):`<tr><td colspan="2"><div class="empty">Aucun client enregistré.</div></td></tr>`}</tbody></table></div></article>`;const counts={};all.forEach(s=>s.items.forEach(i=>{counts[i.productId]=(counts[i.productId]||0)+i.qty}));const top=allProducts().map(p=>({...p,sold:counts[p.id]||0})).sort((a,b)=>b.sold-a.sold),dormant=top.filter(p=>p.sold===0);return `${pageHead("Clients & rapports","Le suivi des ventes, des clients et des articles qui tournent.")}<section class="stat-grid"><article class="card stat-tile"><div class="kpi-label">Ventes enregistrées</div><div class="kpi-value num">${all.length}</div><div class="kpi-meta">Depuis la création de la boutique</div></article><article class="card stat-tile"><div class="kpi-label">Clients connus</div><div class="kpi-value num">${customers().length}</div><div class="kpi-meta">Avec nom et téléphone</div></article><article class="card stat-tile"><div class="kpi-label">Chiffre d’affaires total</div><div class="kpi-value num">${money(all.reduce((a,s)=>a+s.total,0))}</div><div class="kpi-meta">Ventes enregistrées</div></article></section><div class="dashboard-grid"><article class="card section-card"><div class="section-heading"><h2>Articles les plus vendus</h2><span class="section-caption">Quantités enregistrées</span></div><div class="chart-wrap"><canvas id="top-chart"></canvas></div></article><article class="card section-card"><div class="section-heading"><h2>Articles sans vente</h2><span class="section-caption">À regarder de près</span></div><div class="alert-list">${dormant.length?dormant.slice(0,6).map(p=>`<div class="alert-row"><div><div class="alert-name">${escapeHtml(p.name)}</div><div class="alert-code">${escapeHtml(p.code)}</div></div><span class="badge badge-neutral">0 vendu</span></div>`).join(""):`<div class="empty">Chaque article a déjà trouvé preneur.</div>`}</div></article></div><article class="card table-card" style="margin-bottom:14px"><div class="section-card"><div class="section-heading"><h2>Clients</h2><span class="section-caption">Fidèle dès 3 achats</span></div></div><div class="table-scroll"><table><thead><tr><th>Nom</th><th>Téléphone</th><th>Achats</th><th>Total dépensé</th><th>Relation</th></tr></thead><tbody>${customerStats.length?customerStats.map(({c,total,count})=>`<tr><td><strong>${escapeHtml(c.name)}</strong></td><td>${escapeHtml(c.phone||"—")}</td><td>${count}</td><td class="num">${money(total)}</td><td>${count>=3?'<span class="badge badge-green">Client fidèle</span>':'<span class="badge badge-neutral">Client</span>'}</td></tr>`).join(""):`<tr><td colspan="5"><div class="empty">Les clients associés à une vente apparaîtront ici.</div></td></tr>`}</tbody></table></div></article><article class="card table-card"><div class="section-card"><div class="section-heading"><h2>Historique des ventes</h2><span class="section-caption">${all.length} tickets</span></div></div>${salesTable(all.slice(0,30),true)}</article>`}
    function bindOtherSector(select,wrapperId,inputId){
      const wrapper=document.getElementById(wrapperId),input=document.getElementById(inputId);
      const update=()=>{const isOther=select.value==="__other";wrapper.hidden=!isOther;input.required=isOther;if(!isOther)input.value=""};
      select.addEventListener("change",update);update();
    }
    function bindOnboarding(){
      document.getElementById("onboarding-back").onclick=()=>{screen="landing";render()};
      const sectorSelect=document.getElementById("shop-sector");
      bindOtherSector(sectorSelect,"onboard-other-sector-wrap","onboard-other-sector");
      document.getElementById("shop-form").addEventListener("submit",e=>{
        e.preventDefault();
        const sector=sectorSelect.value==="__other"?document.getElementById("onboard-other-sector").value.trim():sectorSelect.value;
        if(!sector){document.getElementById("onboard-other-sector").focus();return}
        seed(document.getElementById("shop-name").value,sector,"Patron / Patronne",document.querySelector('input[name="seed"]:checked').value==="demo");
        screen="app";view="dashboard";cart=[];render();toast("Démo ouverte sur cet appareil.");
      });
    }
    function bindLayout(){
      document.querySelectorAll("[data-view]").forEach(button=>button.onclick=()=>{
        if(button.dataset.view!=="team")cloudCreatedEmployeeCredential=null;
        if(view==="pos"&&button.dataset.view==="cash")posReturnFormState=capturePosFormState();
        view=button.dataset.view;posQuery="";render();document.getElementById("sidebar").classList.remove("open");
      });
      const roleSelect=document.getElementById("role-select");
      if(roleSelect)roleSelect.onchange=e=>{
        user().role=e.target.value;save();cart=[];view=e.target.value==="owner"?"dashboard":"pos";render();
        toast(e.target.value==="owner"?"Mode patron activé.":"Mode vendeur activé.");
      };
      document.getElementById("mobile-menu").onclick=()=>document.getElementById("sidebar").classList.toggle("open");
      const returnToMainSite=()=>{
        if(cloudActiveShop){
          view="dashboard";posQuery="";
          openCloudShop(cloudActiveShop.id,"dashboard");
          return;
        }
        screen="landing";render();
      };
      const siteHomeButton=document.getElementById("site-home");
      if(siteHomeButton)siteHomeButton.onclick=returnToMainSite;
      const appSignoutButton=document.getElementById("app-signout");
      if(appSignoutButton)appSignoutButton.onclick=()=>signOutCloud(appSignoutButton);
      document.getElementById("brand-home").onclick=returnToMainSite;
      const shopListButton=document.getElementById("cloud-shop-list");
      if(shopListButton)shopListButton.onclick=()=>{
        cloudReturnShopId=cloudActiveShop.id;cloudViewMode="shops";leaveCloudWorkspace();screen="cloud";render();
      };
      const subscriptionButton=document.getElementById("cloud-subscription-manage");
      if(subscriptionButton)subscriptionButton.onclick=openSubscriptionDialog;
      document.getElementById("shop-switch").onclick=()=>{
        if(cloudActiveShop&&!isOwner())return;
        const old=document.querySelector(".shop-menu");
        if(old){old.remove();return}
        const el=document.createElement("div");el.className="shop-menu";
        if(cloudActiveShop){
          el.innerHTML=`${cloudShops.map(s=>`<button data-cloud-shop="${s.id}">${escapeHtml(s.name)}${s.id===cloudActiveShop.id?' <span style="color:#ff5a1f">· active</span>':""}</button>`).join("")}<button data-cloud-list style="border-top:1px solid #eee;margin-top:4px;color:#ff5a1f;font-weight:700">Mes boutiques</button>${isOwner()?'<button data-cloud-create style="color:#ff5a1f;font-weight:700">＋ Nouvelle boutique</button>':""}`;
          document.body.appendChild(el);
          el.querySelectorAll("[data-cloud-shop]").forEach(button=>button.onclick=()=>openCloudShop(button.dataset.cloudShop));
          el.querySelector("[data-cloud-list]").onclick=()=>{cloudReturnShopId=cloudActiveShop.id;cloudViewMode="shops";leaveCloudWorkspace();screen="cloud";render()};
          const createCloudShop=el.querySelector("[data-cloud-create]");
          if(createCloudShop)createCloudShop.onclick=()=>{cloudReturnShopId=cloudActiveShop.id;cloudViewMode="create";screen="cloud";render()};
          return;
        }
        el.innerHTML=`${db.shops.map(s=>`<button data-shop="${s.id}">${escapeHtml(s.name)}${s.id===shop().id?' <span style="color:#ff5a1f">· active</span>':""}</button>`).join("")}<button data-create-shop style="border-top:1px solid #eee;margin-top:4px;color:#ff5a1f;font-weight:700">＋ Créer une nouvelle boutique</button>`;
        document.body.appendChild(el);
        el.querySelectorAll("[data-shop]").forEach(button=>button.onclick=()=>{
          db.currentShopId=button.dataset.shop;view="dashboard";cart=[];save();render();
        });
        el.querySelector("[data-create-shop]").onclick=()=>{cloudLoginMode="owner";cloudAuthMode=cloudUser?"login":"signup";cloudViewMode=cloudUser?"create":"auth";screen="cloud";render()};
      };
    }
    async function loadShopAccess(force=false){
      const shopId=cloudActiveShop?.id;
      if(!shopId||!isOwner()||(!force&&(cloudAccessLoadedForShop===shopId||cloudAccessLoadingForShop===shopId||cloudAccessLoadErrorForShop===shopId)))return;
      cloudAccessLoadingForShop=shopId;cloudAccessLoadErrorForShop="";
      if(view==="team")render();
      try{
        await runCloudAction("loadAccess",null,"Chargement des accès employés…",async()=>{
          const accesses=await loadAllPages(
            ()=>supabaseClient.rpc("list_shop_employee_accesses",{p_shop_id:shopId}),
            "les accès employés"
          );
          if(cloudActiveShop?.id===shopId){
            cloudEmployeeAccesses=accesses;
            cloudAccessLoadedForShop=shopId;
          }
        });
      }catch(error){
        if(cloudActiveShop?.id===shopId){
          cloudAccessLoadErrorForShop=shopId;
          toast("Impossible de charger les accès employés. Réessayez dans un instant.");
        }
      }finally{
        if(cloudAccessLoadingForShop===shopId)cloudAccessLoadingForShop="";
        if(cloudActiveShop?.id===shopId&&view==="team")render();
      }
    }
    function bindTeam(){
      if(!cloudActiveShop||!isOwner())return;
      loadShopAccess();
      const retryAccessButton=document.getElementById("cloud-access-retry");
      if(retryAccessButton)retryAccessButton.onclick=()=>loadShopAccess(true);
      document.querySelectorAll("[data-copy-employee]").forEach(button=>button.onclick=async()=>{
        try{
          if(!navigator.clipboard?.writeText)throw new Error("Le presse-papiers n’est pas disponible.");
          await navigator.clipboard.writeText(button.dataset.copyEmployee);
          toast("Identifiant copié.");
        }catch(error){toast("Copie impossible. Sélectionnez l’identifiant et copiez-le manuellement.")}
      });
      document.querySelectorAll("[data-copy-created-credential]").forEach(button=>button.onclick=async()=>{
        try{
          if(!navigator.clipboard?.writeText)throw new Error("Le presse-papiers n’est pas disponible.");
          await navigator.clipboard.writeText(button.dataset.copyCreatedCredential);
          toast("Information copiée.");
        }catch(error){toast("Copie impossible. Sélectionnez l’information et copiez-la manuellement.")}
      });
      const dismissCreatedCredential=document.querySelector("[data-dismiss-created-credential]");
      if(dismissCreatedCredential)dismissCreatedCredential.onclick=()=>{cloudCreatedEmployeeCredential=null;render()};
      document.querySelectorAll("[data-toggle-employee-password]").forEach(button=>button.onclick=()=>{
        const input=document.getElementById(button.dataset.toggleEmployeePassword);
        if(!input)return;
        const show=input.type==="password";
        input.type=show?"text":"password";button.textContent=show?"Masquer":"Afficher";
        button.setAttribute("aria-label",`${show?"Masquer":"Afficher"} ${input.name==="confirm_password"?"la confirmation du mot de passe":"le nouveau mot de passe"}`);
        button.setAttribute("aria-pressed",String(show));
      });
      document.querySelectorAll("[data-reset-employee-access]").forEach(form=>{
        const newPasswordInput=form.elements.namedItem("password"),confirmPasswordInput=form.elements.namedItem("confirm_password");
        const validatePasswordMatch=()=>{
          const mismatch=confirmPasswordInput.value!==""&&confirmPasswordInput.value!==newPasswordInput.value;
          confirmPasswordInput.setCustomValidity(mismatch?"Les mots de passe ne correspondent pas.":"");
          if(mismatch)confirmPasswordInput.setAttribute("aria-invalid","true");
          else confirmPasswordInput.removeAttribute("aria-invalid");
        };
        newPasswordInput.addEventListener("input",validatePasswordMatch);
        confirmPasswordInput.addEventListener("input",validatePasswordMatch);
        form.onsubmit=async event=>{
          event.preventDefault();if(cloudLoading)return;
          const values=new FormData(form),password=String(values.get("password")),confirmPassword=String(values.get("confirm_password"));
          if(password!==confirmPassword){
            confirmPasswordInput.setCustomValidity("Les mots de passe ne correspondent pas.");
            confirmPasswordInput.reportValidity();
            return;
          }
          const shopId=cloudActiveShop.id,accessId=form.dataset.resetEmployeeAccess,button=form.querySelector('button[type="submit"]');
          try{
            await runCloudAction("resetEmployeePassword",button,"Mise à jour du mot de passe…",async()=>{
              const {error}=await supabaseClient.rpc("reset_shop_employee_password",{p_access_id:accessId,p_password:password});
              if(error)throw error;
            });
            if(cloudCreatedEmployeeCredential?.accessId===accessId)cloudCreatedEmployeeCredential=null;
            form.reset();
            toast("Mot de passe modifié. L’employé devra se reconnecter.");
            await loadShopAccess(true);
          }catch(error){toast(userFacingMessage(error.message,"Impossible de modifier le mot de passe. Réessayez."))}
          finally{if(cloudActiveShop?.id===shopId&&view==="team")render()}
        };
      });
      const passwordToggle=document.getElementById("cloud-access-password-toggle");
      if(passwordToggle)passwordToggle.onclick=()=>{
        const input=document.getElementById("cloud-access-password"),show=input.type==="password";
        input.type=show?"text":"password";passwordToggle.textContent=show?"Masquer":"Afficher";
        passwordToggle.setAttribute("aria-label",show?"Masquer le mot de passe":"Afficher le mot de passe");
        passwordToggle.setAttribute("aria-pressed",String(show));
      };
      const generatePasswordButton=document.getElementById("cloud-access-password-generate");
      if(generatePasswordButton)generatePasswordButton.onclick=()=>{
        if(!window.crypto?.getRandomValues){toast("La génération sécurisée n’est pas disponible dans ce navigateur.");return}
        const input=document.getElementById("cloud-access-password");
        input.value=generateEmployeePassword();
        input.setCustomValidity("");
        input.focus();
      };
      const createPasswordInput=document.getElementById("cloud-access-password");
      if(createPasswordInput)createPasswordInput.addEventListener("input",()=>{
        const value=createPasswordInput.value;
        createPasswordInput.setCustomValidity(value&&value.length<8?"Le mot de passe doit contenir au moins 8 caractères.":"");
      });
      document.querySelectorAll("[data-revoke-employee-access]").forEach(button=>button.onclick=async()=>{
        if(cloudLoading||!confirm("Révoquer cet accès employé ? Les sessions associées ne pourront plus utiliser la boutique."))return;
        const shopId=cloudActiveShop.id,accessId=button.dataset.revokeEmployeeAccess;
        try{
          await runCloudAction("revokeEmployeeAccess",button,"Révocation de l’accès employé…",async()=>{
            const {error}=await supabaseClient.rpc("revoke_shop_employee_access",{p_access_id:accessId});
            if(error)throw error;
          });
          if(cloudCreatedEmployeeCredential?.accessId===accessId)cloudCreatedEmployeeCredential=null;
          await loadShopAccess(true);
          toast("Accès employé révoqué.");
        }catch(error){toast("Impossible de révoquer cet accès. Réessayez dans un instant.")}
        finally{if(cloudActiveShop?.id===shopId&&view==="team")render()}
      });
      const form=document.getElementById("cloud-employee-access-form");
      if(form)form.onsubmit=async e=>{
        e.preventDefault();if(cloudLoading)return;
        if(currentCloudShopReadOnly()){toast("Réactivez votre formule pour gérer les accès employés.");return}
        const values=new FormData(form),username=String(values.get("username")).trim().toLowerCase(),password=String(values.get("password")),shopId=cloudActiveShop.id;
        const passwordInput=form.elements.namedItem("password");
        const passwordError=password.length<8?"Le mot de passe doit contenir au moins 8 caractères.":password.length>128?"Le mot de passe ne peut pas dépasser 128 caractères.":"";
        passwordInput.setCustomValidity(passwordError);
        if(passwordError){passwordInput.reportValidity();return}
        const button=form.querySelector('button[type="submit"]');
        try{
          let accessId="";
          await runCloudAction("createEmployeeAccess",button,"Création de l’accès employé…",async()=>{
            const {data,error}=await supabaseClient.rpc("create_shop_employee_access",{p_shop_id:shopId,p_username:username,p_password:password});
            if(error)throw error;
            if(typeof data!=="string"||!data)throw new Error("L’accès a été créé, mais son identifiant n’a pas été renvoyé. Actualisez la page avant de continuer.");
            accessId=data;
          });
          cloudCreatedEmployeeCredential={shopId,accessId,username,password};
          form.reset();
          await loadShopAccess(true);
          toast("Accès créé. Copiez le mot de passe maintenant; vous pourrez le remplacer en cas d’oubli.");
        }catch(error){toast(userFacingMessage(error.message,"Impossible de créer l’accès. Vérifiez le nom d’utilisateur et réessayez."))}
        finally{if(cloudActiveShop?.id===shopId&&view==="team")render()}
      };
    }
    function bindView(){
      document.querySelectorAll("[data-goto]").forEach(b=>b.onclick=()=>{
        if(b.dataset.goto!=="team")cloudCreatedEmployeeCredential=null;
        if(view==="pos"&&b.dataset.goto==="cash")posReturnFormState=capturePosFormState();
        view=b.dataset.goto;render();
      });
      document.querySelectorAll("[data-action]").forEach(b=>b.onclick=()=>openForm(b.dataset.action));
      if(view==="dashboard")drawSalesChart();
      if(view==="products")bindProducts();
      if(view==="pos")bindPos();
      if(view==="cash")bindCash();
      if(view==="reports")drawTopChart();
      if(view==="team")bindTeam();
    }
    function bindProducts(){
      document.querySelectorAll("[data-filter]").forEach(button=>button.onclick=()=>{productFilter=button.dataset.filter;render()});
      const query=document.getElementById("product-search");
      query.oninput=()=>{
        productQuery=query.value;const position=query.selectionStart;render();
        const next=document.getElementById("product-search");next.focus();next.setSelectionRange(position,position);
      };
      document.querySelectorAll("[data-edit-product]").forEach(button=>button.onclick=()=>openForm("edit-product",button.dataset.editProduct));
      document.querySelectorAll("[data-toggle-product-active]").forEach(button=>button.onclick=async()=>{
        if(!isOwner())return;
        if(currentCloudShopReadOnly()){toast("Réactivez votre formule pour modifier les produits.");return}
        const product=allProducts().find(item=>item.id===button.dataset.toggleProductActive);
        if(!product)return;
        const activate=product.active===false;
        if(!confirm(`${activate?"Réactiver":"Archiver"} « ${product.name} » ?`))return;
        if(cloudActiveShop){
          try{
            await runCloudAction("setProductActive",button,activate?"Réactivation du produit…":"Archivage du produit…",async()=>{
              const {error}=await supabaseClient.rpc("set_shop_product_active",{p_shop_id:cloudActiveShop.id,p_product_id:product.id,p_is_active:activate});
              if(error)throw error;
              await refreshCloudWorkspace();
            });
          }catch(error){toast(`${activate?"Réactivation":"Archivage"} impossible. ${userFacingMessage(error.message,"Réessayez plus tard.")}`);return}
        }else{
          product.active=activate;save();
        }
        render();toast(activate?"Produit réactivé dans le catalogue.":"Produit archivé. Son historique est conservé.");
      });
    }
    function cartSubtotal(){return cart.reduce((total,item)=>{const product=products().find(value=>value.id===item.productId);return total+(product?product.price*item.qty:0)},0)}
    function cartTotal(){const discount=Math.max(0,Number(document.getElementById("discount")?.value)||0);return cartSubtotal()-Math.min(cartSubtotal(),discount)}
    function updateTicket(){
      const area=document.getElementById("ticket-items");if(!area)return;
      const subtotal=cartSubtotal(),discountInput=document.getElementById("discount");
      if(discountInput){
        discountInput.max=String(subtotal);
        const discount=Number(discountInput.value)||0;
        if(discount>subtotal)discountInput.value=String(subtotal);
        if(discount<0)discountInput.value="0";
      }
      area.innerHTML=ticketLines();
      document.getElementById("ticket-count").textContent=`${cart.reduce((a,i)=>a+i.qty,0)} article(s)`;
      document.getElementById("ticket-total").textContent=money(cartTotal());
      const received=Number(document.getElementById("received")?.value)||0;
      document.getElementById("change-value").textContent=money(Math.max(0,received-cartTotal()));
      area.querySelectorAll("[data-qty]").forEach(button=>button.onclick=()=>{
        const item=cart.find(value=>value.productId===button.dataset.qty),product=products().find(value=>value.id===button.dataset.qty);
        if(!item||!product)return;
        const next=item.qty+Number(button.dataset.delta);
        if(next<=0)cart=cart.filter(value=>value.productId!==button.dataset.qty);
        else if(next<=product.stock)item.qty=next;
        else toast("Le stock disponible est insuffisant.");
        updateTicket();
      });
    }
    function bindPos(){
      document.querySelectorAll("[data-add]").forEach(button=>button.onclick=()=>{
        const product=products().find(value=>value.id===button.dataset.add);if(!product)return;
        const line=cart.find(value=>value.productId===product.id);
        if(line){if(line.qty<product.stock)line.qty++;else toast("Le stock disponible est insuffisant.")}
        else cart.push({productId:product.id,qty:1});
        updateTicket();
      });
      const search=document.getElementById("pos-search");
      search.oninput=event=>{posQuery=event.target.value;const position=event.target.selectionStart;render();const next=document.getElementById("pos-search");next.focus();next.setSelectionRange(position,position)};
      document.getElementById("discount").oninput=updateTicket;
      document.getElementById("received").oninput=updateTicket;
      document.getElementById("payment").onchange=event=>{
        if(event.target.value!=="Espèces / Cash"){cashOpenPrompt=false;document.getElementById("cash-open-warning")?.remove()}
      };
      document.getElementById("customer").onchange=event=>document.getElementById("new-customer-fields").style.display=event.target.value==="__new"?"block":"none";
      const openCash=document.getElementById("open-cash-from-pos");
      if(openCash)openCash.onclick=()=>{posReturnFormState=capturePosFormState();cashOpenPrompt=false;view="cash";render()};
      const checkoutButton=document.getElementById("checkout");
      checkoutButton.onclick=checkout;
      if(posReturnFormState){const state=posReturnFormState;posReturnFormState=null;restorePosFormState(state)}
      updateTicket();
    }
    async function checkout(){
      if(checkoutInProgress)return;
      checkoutInProgress=true;
      try{await processCheckout()}
      finally{checkoutInProgress=false}
    }
    async function processCheckout(){
      const shopId=cloudActiveShop?.id;
      if(currentCloudShopReadOnly()){
        toast("Réactivez votre formule pour enregistrer de nouvelles ventes.");
        return;
      }
      if(shopId&&pendingSaleStorageErrorShopId===shopId){toast(pendingSaleStorageError);return}
      const pending=shopId?readPendingCloudSale(shopId):null;
      if(pending){
        const checkoutButton=document.getElementById("checkout");
        let saleId=null,saleSaved=false;
        try{
          await runCloudAction("saveSale",checkoutButton,"Vérification de la vente…",async()=>{
            const {data,error}=await supabaseClient.rpc("record_sale",pending.payload);
            if(error)throw error;
            saleId=data;saleSaved=true;
            clearPendingCloudSale(shopId);
            await refreshCloudWorkspace();
          });
          cart=[];
          currentReceipt=db.sales.find(sale=>sale.id===saleId)||null;
          render();
          if(currentReceipt)showReceipt(currentReceipt);
          toast(pendingSaleStorageErrorShopId===shopId?pendingSaleStorageError:"Vente enregistrée. Le stock est à jour.");
        }catch(error){
          if(saleSaved){cart=[];render();toast("Vente enregistrée. Les données n’ont pas pu être actualisées ; rechargez la page pour vérifier le stock.")}
          else{
            if(error?.code)clearPendingCloudSale(shopId);
            render();
            toast(error?.code?"Vente refusée. Vérifiez les informations, puis réessayez.":"Résultat incertain. Actualisez l’historique avant de réessayer afin d’éviter un doublon.");
          }
        }
        return;
      }
      if(!cart.length){toast("Ajoutez au moins un article au ticket.");return}
      for(const item of cart){
        const product=products().find(value=>value.id===item.productId);
        if(!product||product.stock<item.qty){toast(`Stock insuffisant pour ${product?.name||"un article"}.`);return}
      }
      const payment=document.getElementById("payment").value,total=cartTotal(),received=Number(document.getElementById("received").value)||0;
      if(payment==="Espèces / Cash"&&!activeRegister()){
        cashOpenPrompt=true;posReturnFormState=capturePosFormState();render();
        return;
      }
      if(payment!=="Crédit client"&&received<total){toast("Le montant reçu ne couvre pas le total.");return}
      const subtotal=cartSubtotal(),discount=Math.max(0,Number(document.getElementById("discount").value)||0);
      if(discount>subtotal){toast("La remise ne peut pas dépasser le sous-total.");return}
      let customerId=document.getElementById("customer").value,customerName="Client comptoir";
      const checkoutButton=cloudActiveShop?document.getElementById("checkout"):null;
      if(customerId==="__new"){
        customerName=document.getElementById("new-customer-name").value.trim();
        const phone=document.getElementById("new-customer-phone").value.trim();
        if(!customerName){toast("Saisissez le nom du client.");return}
        if(cloudActiveShop){
          try{
            customerId=await runCloudAction("addCustomer",checkoutButton,"Ajout du client…",async()=>{
              const {data,error}=await supabaseClient.from("customers").insert({shop_id:cloudActiveShop.id,name:customerName,phone}).select("id").single();
              if(error)throw error;
              return data.id;
            });
          }catch(error){toast(`Ajout du client impossible. ${userFacingMessage(error.message,"Vérifiez votre connexion, puis réessayez.")}`);return}
        }else{
          const customer={id:uid("cus"),shopId:shop().id,name:customerName,phone,createdAt:new Date().toISOString()};
          db.customers.push(customer);customerId=customer.id;
        }
      }else if(customerId){
        const customer=customers().find(value=>value.id===customerId);
        customerName=customer?.name||customerName;
      }
      if(payment==="Crédit client"&&!customerId){toast("Choisissez le client qui prend les articles à crédit.");return}
      if(cloudActiveShop){
        const paymentMethods={"Espèces / Cash":"cash","MTN MoMo":"mtn_momo","Moov Money":"moov_money","Celtiis":"celtiis","Carte":"card","Crédit client":"customer_credit"};
        const payload={
          p_shop_id:cloudActiveShop.id,
          p_customer_id:customerId||null,
          p_payment_method:paymentMethods[payment],
          p_items:cart.map(item=>({product_id:item.productId,quantity:item.qty})),
          p_idempotency_key:uuid(),
          p_discount:discount,
          p_amount_received:payment==="Crédit client"?0:received
        };
        try{savePendingCloudSale(cloudActiveShop.id,{key:payload.p_idempotency_key,payload})}
        catch{toast("La vente n’a pas été envoyée : le stockage de reprise est indisponible.");return}
        let saleId=null,saleSaved=false;
        try{
          await runCloudAction("saveSale",checkoutButton,"Enregistrement de la vente…",async()=>{
            const result=await supabaseClient.rpc("record_sale",payload);
            if(result.error)throw result.error;
            saleId=result.data;saleSaved=true;
            clearPendingCloudSale(cloudActiveShop.id);
            await refreshCloudWorkspace();
          });
          cart=[];
          currentReceipt=db.sales.find(sale=>sale.id===saleId)||null;
          render();
          if(currentReceipt)showReceipt(currentReceipt);
          toast(pendingSaleStorageErrorShopId===cloudActiveShop.id?pendingSaleStorageError:"Vente enregistrée. Le stock est à jour.");
        }catch(error){
          if(saleSaved){cart=[];render();toast("Vente enregistrée. Les données n’ont pas pu être actualisées ; rechargez la page pour vérifier le stock.")}
          else{
            if(error?.code)clearPendingCloudSale(cloudActiveShop.id);
            render();
            toast(error?.code?"Vente impossible. Vérifiez les informations, puis réessayez.":"Résultat incertain. Actualisez l’historique avant de réessayer afin d’éviter un doublon.");
          }
        }
        return;
      }
      const items=cart.map(item=>{
        const product=products().find(value=>value.id===item.productId);
        return {productId:product.id,code:product.code,name:product.name,qty:item.qty,price:product.price,cost:product.cost};
      });
      const now=new Date(),date=now.toISOString(),number=`REC-${now.getFullYear()}-${String(sales().length+1).padStart(3,"0")}`;
      const sale={id:uid("sale"),shopId:shop().id,number,items,subtotal:items.reduce((sum,item)=>sum+item.price*item.qty,0),discount,total,payment,received:payment==="Crédit client"?0:received,change:payment==="Espèces / Cash"?Math.max(0,received-total):0,customerId:customerId||"",customerName,date,seller:user().name};
      items.forEach(item=>{const product=products().find(value=>value.id===item.productId);product.stock-=item.qty});
      db.sales.push(sale);
      if(payment!=="Crédit client"){
        const register=activeRegister();
        if(register){register.payments=register.payments||{};register.payments[payment]=(register.payments[payment]||0)+total}
      }else if(customerId){
        const customer=customers().find(value=>value.id===customerId);if(customer)customer.credit=(customer.credit||0)+total;
      }
      save();currentReceipt=sale;cart=[];render();showReceipt(sale);toast("Vente enregistrée. Le stock est à jour.");
    }
    function bindCash(){
      const summaryRefresh=document.getElementById("cash-summary-refresh"),summaryRetry=document.getElementById("cash-summary-retry");
      summaryRefresh?.addEventListener("click",()=>loadCashSummary(true));
      summaryRetry?.addEventListener("click",()=>loadCashSummary(true));
      const historyRefresh=document.getElementById("cash-history-refresh"),historyRetry=document.getElementById("cash-history-retry");
      historyRefresh?.addEventListener("click",()=>loadCashHistory(true));
      historyRetry?.addEventListener("click",()=>loadCashHistory(true));
      const opening=document.getElementById("open-register");
      if(opening)opening.onclick=async()=>{
        cashActionNotice="";
        const amount=Number(document.getElementById("opening-fund").value);
        if(amount<0||!Number.isFinite(amount)){toast("Saisissez un fond de caisse valide.");return}
        if(cloudActiveShop){
          try{
            await runCloudAction("openCashRegister",opening,"Ouverture de la caisse…",async()=>{
              const {error}=await supabaseClient.rpc("open_cash_register",{p_shop_id:cloudActiveShop.id,p_opening_amount:amount});
              if(error)throw error;
              await refreshCloudWorkspace();
              cloudCashSummaryLoadedForShop="";cloudCashHistoryLoadedForShop="";
            });
          }catch(error){
            cashActionNotice=userFacingMessage(error.message,"La caisse n’a pas pu être ouverte. Vérifiez votre connexion, puis réessayez.");
            cashActionNoticeType="error";render();toast(cashActionNotice);return
          }
        }else{
          db.cash_registers.push({id:uid("reg"),shopId:shop().id,date:todayISO(),opening:amount,status:"open",openedAt:new Date().toISOString(),counted:null});
          save();
        }
        cashOpenPrompt=false;
        cashCountDraft="";cashCountDraftRegisterId="";
        cashActionNotice="La caisse est ouverte.";cashActionNoticeType="success";
        render();toast("Caisse ouverte.");
      };
      const counted=document.getElementById("counted");
      if(counted){
        counted.oninput=()=>{
          const value=counted.value===""?null:Number(counted.value),register=activeRegister();
          cashCountDraft=value===null?"":String(value);cashCountDraftRegisterId=register?.id||"";
          if(register)register.counted=value;
          if(!cloudActiveShop)save();
          const expected=cloudActiveShop&&cloudCashSummary?.id===register?.id
            ?Number(cloudCashSummary.expected_cash)||0
            :(register?.opening||0)+(register?registerSalesFor(register):[]).filter(sale=>sale.payment==="Espèces / Cash").reduce((sum,sale)=>sum+sale.total,0);
          document.getElementById("cash-gap").textContent=value===null?"À saisir":money(value-expected);
          document.getElementById("cash-gap").style.color=value===null?"":value-expected===0?"#168b40":value-expected<0?"#d93838":"#d97706";
        };
        const closeButton=document.getElementById("close-register");
        closeButton?.addEventListener("click",async()=>{
          cashActionNotice="";
          const register=activeRegister(),amount=document.getElementById("counted").value;
          if(!register){toast("Aucune caisse ouverte à clôturer.");return}
          if(amount===""){toast("Saisissez le montant réellement compté.");return}
          if(cloudActiveShop){
            try{
              let difference=0,refreshError=null;
              await runCloudAction("closeCashRegister",closeButton,"Clôture de la caisse…",async()=>{
                const {data,error}=await supabaseClient.rpc("close_cash_register",{p_register_id:register.id,p_counted_amount:Number(amount)});
                if(error)throw error;
                difference=Number(data);
                register.counted=Number(amount);register.gap=difference;register.expected=Number(amount)-difference;
                register.status="closed";register.closedAt=new Date().toISOString();
                cloudCashSummaryLoadedForShop="";cloudCashHistoryLoadedForShop="";
                try{await refreshCloudWorkspace()                }catch(error){
                    refreshError=true;
                }
              });
              cashCountDraft="";cashCountDraftRegisterId="";
              cashActionNotice=refreshError
                ?`Caisse clôturée. Écart : ${money(difference)}. Actualisez l’écran pour recharger les données.`
                :`Caisse clôturée. Écart : ${money(difference)}.`;
              cashActionNoticeType="success";
              render();
              toast(cashActionNotice);
            }catch(error){
              cashActionNotice=userFacingMessage(error.message,"La caisse n’a pas pu être clôturée. Vérifiez votre connexion, puis réessayez.");
              cashActionNoticeType="error";render();toast(cashActionNotice);
            }
            return;
          }
          const expected=register.opening+registerSalesFor(register).filter(sale=>sale.payment==="Espèces / Cash").reduce((sum,sale)=>sum+sale.total,0);
          register.counted=Number(amount);register.gap=register.counted-expected;register.status="closed";register.closedAt=new Date().toISOString();
          cashCountDraft="";cashCountDraftRegisterId="";
          save();render();toast(`Caisse clôturée. Écart : ${money(register.gap)}.`);
        });
      }
      if(cloudActiveShop)loadCashSummary();
      if(cloudActiveShop&&isOwner())loadCashHistory();
    }
    function openForm(kind,productId=null){
      if(currentCloudShopReadOnly()){
        toast("Réactivez votre formule pour modifier cette boutique.");
        return;
      }
      const isProduct=kind==="add-product"||kind==="edit-product",isEdit=kind==="edit-product";
      const product=isEdit?allProducts().find(item=>item.id===productId):null;
      if(isEdit&&!product)return;
      const title=isEdit?"Modifier un produit":isProduct?"Ajouter un produit":"Enregistrer un arrivage";
      const productOptions=products().map(product=>`<option value="${product.id}">${escapeHtml(product.code)} · ${escapeHtml(product.name)}</option>`).join("");
      const body=isProduct
        ?`<div class="form-group"><label class="field-label">Code produit</label><input class="field" name="code" required placeholder="Ex. PER-026" value="${escapeHtml(product?.code||"")}"></div><div class="form-group"><label class="field-label">Nom du produit</label><input class="field" name="name" required placeholder="Nom affiché en caisse" value="${escapeHtml(product?.name||"")}"></div><div class="form-group"><label class="field-label">Catégorie</label><input class="field" name="category" required placeholder="Ex. Cosmétiques & mèches" value="${escapeHtml(product?.category||"")}"></div><div class="field-row"><div class="form-group"><label class="field-label">Prix d’achat (FCFA)</label><input class="field" name="cost" required type="number" min="0" value="${isEdit?Number(product.cost)||0:""}"></div><div class="form-group"><label class="field-label">Prix de vente (FCFA)</label><input class="field" name="price" required type="number" min="0" value="${isEdit?Number(product.price)||0:""}"></div></div>${isEdit?`<div class="form-group"><label class="field-label">Seuil d’alerte</label><input class="field" name="threshold" required type="number" min="0" value="${Number(product.threshold)||0}"></div><p class="form-hint">Le stock se modifie avec un arrivage afin de conserver l’historique des mouvements.</p>`:`<div class="field-row"><div class="form-group"><label class="field-label">Stock actuel</label><input class="field" name="stock" required type="number" min="0" value="0"></div><div class="form-group"><label class="field-label">Seuil d’alerte</label><input class="field" name="threshold" required type="number" min="0" value="3"></div></div>`}`
        :`<div class="form-group"><label class="field-label">Fournisseur</label><input class="field" name="supplier" required placeholder="Nom du fournisseur ou du marché"></div><div class="form-group"><label class="field-label">Produit reçu</label><select class="field" name="product" required>${productOptions||'<option value="">Ajoutez d’abord un produit</option>'}</select></div><div class="field-row"><div class="form-group"><label class="field-label">Quantité achetée</label><input class="field" name="qty" type="number" min="1" required></div><div class="form-group"><label class="field-label">Prix d’achat unitaire (FCFA)</label><input class="field" name="cost" type="number" min="0" required></div></div>`;
      const backdrop=document.createElement("div");backdrop.className="modal-backdrop";
      backdrop.innerHTML=`<section class="modal" role="dialog" aria-modal="true"><div class="modal-head"><h2 class="modal-title">${title}</h2><button class="modal-close" type="button" aria-label="Fermer">×</button></div><form class="modal-body" id="entry-form">${body}<div class="modal-actions"><button type="button" class="btn" data-cancel>Annuler</button><button type="submit" class="btn btn-primary">${isEdit?"Enregistrer les modifications":isProduct?"Ajouter au catalogue":"Enregistrer l’arrivage"}</button></div></form></section>`;
      document.body.appendChild(backdrop);
      const close=()=>backdrop.remove();
      backdrop.querySelector(".modal-close").onclick=close;
      backdrop.querySelector("[data-cancel]").onclick=close;
      backdrop.onclick=event=>{if(event.target===backdrop)close()};
      const submitButton=backdrop.querySelector('button[type="submit"]');
      backdrop.querySelector("form").onsubmit=async event=>{
        event.preventDefault();
        const form=new FormData(event.currentTarget);
        if(isProduct){
          const code=String(form.get("code")).trim().toUpperCase(),name=String(form.get("name")).trim(),category=String(form.get("category")).trim();
          if(allProducts().some(item=>item.id!==product?.id&&item.code.toLowerCase()===code.toLowerCase())){toast("Ce code produit existe déjà.");return}
          const cost=Number(form.get("cost")),price=Number(form.get("price")),stock=Number(form.get("stock")),threshold=Number(form.get("threshold"));
          if(cloudActiveShop){
            try{
              await runCloudAction(isEdit?"updateProduct":"addProduct",submitButton,isEdit?"Mise à jour du produit…":"Ajout du produit…",async()=>{
                const {error}=isEdit
                  ?await supabaseClient.rpc("update_shop_product",{p_shop_id:cloudActiveShop.id,p_product_id:product.id,p_code:code,p_name:name,p_category:category,p_price:price,p_unit_cost:cost,p_alert_threshold:threshold})
                  :await supabaseClient.rpc("add_shop_product",{p_shop_id:cloudActiveShop.id,p_code:code,p_name:name,p_category:category,p_price:price,p_unit_cost:cost,p_stock:stock,p_alert_threshold:threshold});
                if(error)throw error;
                await refreshCloudWorkspace();
              });
            }catch(error){toast(`${isEdit?"Modification":"Ajout"} impossible. ${userFacingMessage(error.message,"Vérifiez votre connexion, puis réessayez.")}`);return}
          }else if(isEdit)Object.assign(product,{code,name,category,cost,price,threshold});
          else db.products.push({id:uid("prd"),shopId:shop().id,code,name,category,cost,price,stock,threshold,active:true});
        }else{
          const product=products().find(item=>item.id===form.get("product"));
          if(!product){toast("Choisissez une référence valide.");return}
          const supplierName=String(form.get("supplier")).trim(),quantity=Number(form.get("qty")),cost=Number(form.get("cost"));
          if(cloudActiveShop){
            try{
              await runCloudAction("receiveStock",submitButton,"Enregistrement de l’arrivage…",async()=>{
                const {error}=await supabaseClient.rpc("receive_stock",{p_shop_id:cloudActiveShop.id,p_supplier_name:supplierName,p_product_id:product.id,p_quantity:quantity,p_unit_cost:cost,p_supplier_phone:""});
                if(error)throw error;
                await refreshCloudWorkspace();
              });
            }catch(error){toast(`Arrivage impossible. ${userFacingMessage(error.message,"Vérifiez votre connexion, puis réessayez.")}`);return}
          }else{
            const supplier=db.suppliers.find(item=>item.shopId===shop().id&&item.name.toLowerCase()===supplierName.toLowerCase());
            if(!supplier)db.suppliers.push({id:uid("sup"),shopId:shop().id,name:supplierName});
            product.stock+=quantity;product.cost=cost;db.purchases=db.purchases||[];
            db.purchases.push({id:uid("buy"),shopId:shop().id,supplierName,productId:product.id,productName:product.name,qty:quantity,cost,date:new Date().toISOString()});
          }
        }
        if(!cloudActiveShop)save();
        close();render();toast(isEdit?"Produit modifié.":isProduct?"Produit ajouté au catalogue.":"Stock mis à jour.");
      };
    }
    function showReceipt(sale){
      const currentShop=shop(),modal=document.createElement("div");
      modal.className="modal-backdrop";
      const items=sale.items.map(i=>`<tr><td>${escapeHtml(i.name)}<br>${i.qty} × ${money(i.price)}</td><td style="text-align:right">${money(i.qty*i.price)}</td></tr>`).join("");
      modal.innerHTML=`<section class="modal" role="dialog" aria-modal="true"><div class="modal-head no-print"><h2 class="modal-title">Reçu de vente</h2><button class="modal-close" aria-label="Fermer">×</button></div><div class="modal-body"><div class="receipt receipt-print"><div class="receipt-brand"><h2>${escapeHtml(currentShop.name)}</h2><p>${escapeHtml(currentShop.sector)} · Bénin</p>${currentShop.phone?`<p>Tél. ${escapeHtml(currentShop.phone)}</p>`:""}<p>Merci pour votre achat</p></div><div class="receipt-meta"><div>Reçu : <strong>${escapeHtml(sale.number)}</strong></div><div>Date : ${new Date(sale.date).toLocaleString("fr-FR")}</div><div>Client : ${escapeHtml(sale.customerName)}</div><div>Boutique : ${escapeHtml(currentShop.name)}</div></div><table class="receipt-table"><thead><tr><th>Article</th><th style="text-align:right">Montant</th></tr></thead><tbody>${items}</tbody></table><div class="receipt-total"><span>${sale.payment==="Crédit client"?"Total à régler":"Total payé"}</span><strong>${money(sale.total)}</strong></div><div style="font-size:10px;display:flex;justify-content:space-between;margin-top:6px"><span>Paiement : ${escapeHtml(sale.payment)}</span><span>Remise : ${money(sale.discount)}</span></div>${sale.payment==="Espèces / Cash"?`<div style="font-size:10px;display:flex;justify-content:space-between;margin-top:5px"><span>Reçu : ${money(sale.received)}</span><span>Monnaie : ${money(sale.change)}</span></div>`:""}<div class="receipt-foot">À bientôt chez ${escapeHtml(currentShop.name)}.</div></div><div class="modal-actions no-print"><button class="btn" data-print>Imprimer</button><button class="btn btn-primary" data-whatsapp>Envoyer sur WhatsApp</button></div></div></section>`;
      document.body.appendChild(modal);
      const close=()=>modal.remove();
      modal.querySelector(".modal-close").onclick=close;
      modal.onclick=e=>{if(e.target===modal)close()};
      modal.querySelector("[data-print]").onclick=()=>window.print();
      modal.querySelector("[data-whatsapp]").onclick=()=>{
        const phone=customers().find(c=>c.id===sale.customerId)?.phone||"";
        const message=[`${currentShop.name} · Reçu ${sale.number}`,dateLabel(sale.date),...sale.items.map(i=>`${i.qty} × ${i.name} : ${money(i.qty*i.price)}`),`Total : ${money(sale.total)}`,`Paiement : ${sale.payment}`,`Merci pour votre achat.`].join("\n");
        window.open(`https://wa.me/${phone.replace(/\D/g,"")}?text=${encodeURIComponent(message)}`,"_blank","noopener,noreferrer");
      };
    }
    function drawSalesChart(){const canvas=document.getElementById("sales-chart");if(!canvas||!window.Chart)return;const labels=[],values=[];for(let i=6;i>=0;i--){const d=new Date();d.setDate(d.getDate()-i);const key=dateKey(d);labels.push(d.toLocaleDateString("fr-FR",{weekday:"short"}));values.push(sales().filter(s=>dateKey(s.date)===key).reduce((a,s)=>a+s.total,0))}if(chartInstances.sales)chartInstances.sales.destroy();const ctx=canvas.getContext("2d"),gradient=ctx.createLinearGradient(0,0,0,220);gradient.addColorStop(0,"rgba(255,90,31,.16)");gradient.addColorStop(1,"rgba(255,90,31,0)");chartInstances.sales=new Chart(ctx,{type:"line",data:{labels,datasets:[{data:values,borderColor:"#ff5a1f",backgroundColor:gradient,fill:true,tension:.36,pointRadius:3,pointBackgroundColor:"#ff5a1f",pointBorderWidth:2,pointBorderColor:"#fff",borderWidth:2}]},options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{display:false},tooltip:{callbacks:{label:c=>money(c.raw)}}},scales:{x:{grid:{display:false},border:{display:false},ticks:{color:"#93958f",font:{size:10}}},y:{beginAtZero:true,grid:{color:"#f0efeb"},border:{display:false},ticks:{color:"#93958f",font:{size:9},callback:v=>v>=1000?`${v/1000}k`:v}}}}})}
    function drawTopChart(){const canvas=document.getElementById("top-chart");if(!canvas||!window.Chart)return;const counts={};sales().forEach(s=>s.items.forEach(i=>counts[i.productId]=(counts[i.productId]||0)+i.qty));const list=allProducts().map(p=>({name:p.name,qty:counts[p.id]||0})).sort((a,b)=>b.qty-a.qty).slice(0,5);if(chartInstances.top)chartInstances.top.destroy();chartInstances.top=new Chart(canvas.getContext("2d"),{type:"bar",data:{labels:list.map(x=>x.name.length>18?x.name.slice(0,17)+"…":x.name),datasets:[{data:list.map(x=>x.qty),backgroundColor:["#8b7fbd","#a79ccb","#b8b0d1","#c8c2db","#d7d2e3"],borderRadius:5,barThickness:18}]},options:{indexAxis:"y",responsive:true,maintainAspectRatio:false,plugins:{legend:{display:false}},scales:{x:{beginAtZero:true,grid:{color:"#f0efeb"},border:{display:false},ticks:{stepSize:1,color:"#92948e",font:{size:9}}},y:{grid:{display:false},border:{display:false},ticks:{color:"#5f625e",font:{size:10}}}}}})}
    function toast(message){const old=document.querySelector(".toast");if(old)old.remove();const el=document.createElement("div");el.className="toast";el.textContent=cleanPublicCopy(userFacingMessage(message));document.body.appendChild(el);setTimeout(()=>el.remove(),3000)}
    document.addEventListener("click",event=>{
      if(!(event.target instanceof Element))return;
      const legalLink=event.target.closest("[data-legal]");
      if(!legalLink)return;
      event.preventDefault();
      openLegalDocument(legalLink.dataset.legal);
    });
    const searchParams=new URLSearchParams(window.location.search),hashParams=new URLSearchParams(window.location.hash.replace(/^#/,""));
    const recoveryType=searchParams.get("type")==="recovery"||hashParams.get("type")==="recovery";
    const recoveryError=["error","error_code","error_description"].some(key=>searchParams.has(key)||hashParams.has(key));
    const expiredRecoveryCode=searchParams.get("error_code")==="otp_expired"||hashParams.get("error_code")==="otp_expired";
    const recoveryCallback=recoveryType||expiredRecoveryCode;
    const employeeAccessLink=searchParams.get("acces")==="employe";
    const authCallback=searchParams.has("code")||window.location.hash.includes("access_token")||recoveryCallback;
    if(recoveryCallback){
      screen="cloud";cloudLoginMode="owner";cloudAuthMode="login";
      cloudRecoveryMode=recoveryError||expiredRecoveryCode?"invalid":"pending";
      cloudSessionChecked=recoveryError||expiredRecoveryCode;
    }else if(employeeAccessLink)cloudLoginMode="employee";
    if(supabaseClient&&(authCallback||employeeAccessLink)){screen="cloud";if(!recoveryError&&!expiredRecoveryCode)cloudSessionChecked=false}
    if(supabaseClient){
      supabaseClient.auth.onAuthStateChange((event,session)=>{
        if(event!=="PASSWORD_RECOVERY")return;
        cloudUser=session?.user||null;cloudRecoveryMode="update";cloudLoginMode="owner";cloudAuthMode="login";
        cloudNotice="";cloudNoticeType="error";cloudSessionChecked=true;cloudViewMode="auth";screen="cloud";
        finishCloudLoading(true);render();
      });
      if(cloudRecoveryMode==="pending"){
        supabaseClient.auth.getSession().then(({data,error})=>{
          if(cloudRecoveryMode!=="pending")return;
          if(error){
            cloudRecoveryMode=isInvalidRecoveryLinkError(error)?"invalid":"error";
            cloudSessionChecked=true;
          }else if(!data.session){
            cloudRecoveryMode="invalid";cloudSessionChecked=true;
          }else{
            cloudUser=data.session.user;cloudRecoveryMode="update";cloudSessionChecked=true;
          }
          render();
        }).catch(()=>{
          if(cloudRecoveryMode!=="pending")return;
          cloudRecoveryMode="error";cloudSessionChecked=true;render();
        });
      }
    }
    render();
  })();

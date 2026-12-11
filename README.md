# Stokmo

## Fichiers

- `index.html` : structure de la page et chargement des ressources.
- `styles.css` : styles de la page d’accueil et de l’application.
- `app.js` : interface, caisse, catalogue, démonstration locale et accès Supabase.
- `supabase-config.js` : URL Supabase et clé publishable, non secrète, utilisée par le navigateur.
- `supabase.sql` : schéma, politiques, essais, offres, paiements et fonctions métier.
- `supabase/functions/geniuspay-checkout/` : démarrage sécurisé du checkout GeniusPay en production.
- `supabase/functions/geniuspay-webhook/` : vérification HMAC et confirmation serveur des paiements GeniusPay.
- `supabase/migrations/` : migration incrémentale vers GeniusPay, sans réécriture de l’historique SasPay.
- `supabase/functions/subscription-reminders/` : rappels d’échéance et envoi e-mail facultatif.

## Offres

- **Solo** : 5 000 XOF par mois, une boutique maximum et deux codes employés maximum par boutique.
- **Croissance** : 10 000 XOF par mois, jusqu’à cinq boutiques et des codes employés illimités par boutique.
- **Réseau** : 20 000 XOF par mois, jusqu’à dix boutiques et des codes employés illimités par boutique.

Les mêmes fonctionnalités Stokmo sont disponibles pour toutes les formules ; les différences appliquées sont les limites de boutiques et de codes employés.

La première boutique créée par un gérant démarre un essai gratuit de 30 jours. Les boutiques supplémentaires ne recommencent pas l’essai. Les comptes existants sont migrés depuis la date de création de leur première boutique ; si cette date remonte à plus de 30 jours, leur espace devient consultable en lecture seule jusqu’à un paiement confirmé. Sauvegardez la base et vérifiez ces dates avant d’exécuter la migration en production.

L’abonnement est payé manuellement en GeniusPay, en XOF, pour 30 jours après confirmation. Il n’y a pas de prélèvement automatique. Une demande non confirmée après 15 minutes est annulée. Si GeniusPay confirme un succès après ce délai, l’abonnement reste inactif, le paiement est placé en vérification manuelle et un nouveau checkout est bloqué jusqu’à résolution.

## Mise en place Supabase et GeniusPay

1. Dans Supabase **Authentication → Sign In / Providers**, activer l’authentification par e-mail et **Anonymous Sign-Ins** pour les employés. Dans **Authentication → URL Configuration**, ajouter l’origine utilisée pour les tests locaux (par exemple `http://localhost:5000`) aux URLs autorisées. Le domaine public pourra être ajouté plus tard. Configurer un SMTP pour les courriels de confirmation si nécessaire.
2. Sauvegarder la base. Pour une nouvelle installation, exécuter `supabase.sql` dans **SQL Editor**. Pour une installation existante, appliquer les migrations non encore exécutées de `supabase/migrations/` dans l’ordre des noms avec Supabase CLI (`supabase db push`), ou exécuter leurs contenus dans **SQL Editor**. La migration `20261112100000_geniuspay_pro_billing.sql` conserve les paiements et fonctions SasPay historiques, empêche de nouveaux checkouts SasPay et permet à leurs anciens webhooks de continuer à traiter les paiements déjà en cours. La migration `20261211194000_employee_password_min_8.sql` permet des mots de passe employés de 8 à 128 caractères pour la création comme pour la réinitialisation. Les paiements GeniusPay restent protégés par les fonctions SQL et RLS.
3. Activer l’extension `pg_cron`, puis exécuter [`supabase/pending-payments-expiry-cron.sql`](./supabase/pending-payments-expiry-cron.sql) dans **SQL Editor**. Le job annule chaque minute (`* * * * *`) les paiements GeniusPay ou SasPay en attente depuis plus de 15 minutes. Une fois les paiements SasPay déjà en cours expirés et traités, supprimer les anciennes Edge Functions `saspay-checkout` et `saspay-webhook` du projet.
4. Pour les rappels, activer `pg_cron` et `pg_net`, enregistrer le secret interne `subscription-reminders-secret` dans **Database → Vault**, puis programmer l’appel quotidien ci-dessous dans **Integrations → Cron**. Le secret doit être le même que `SUBSCRIPTION_REMINDERS_SECRET` dans les secrets Edge; ne le mettez pas dans le dépôt.

   ```sql
   select cron.schedule(
     'subscription-reminders-daily',
     '0 8 * * *',
     $$
     select net.http_post(
       url := 'https://<PROJECT_REF>.supabase.co/functions/v1/subscription-reminders',
       headers := jsonb_build_object(
         'Content-Type', 'application/json',
         'x-cron-secret', (
           select decrypted_secret
           from vault.decrypted_secrets
           where name = 'subscription-reminders-secret'
         )
       ),
       body := '{}'::jsonb
     );
     $$
   );
   ```

   Cette tâche crée des notifications dans l’application. Pour l’e-mail, configurer aussi `RESEND_API_KEY` et `RESEND_FROM_EMAIL`; sans ces deux paramètres, l’envoi e-mail est désactivé et les notifications dans l’application restent actives. Les messages e-mail échoués sont retentés au prochain passage.
5. Dans GeniusPay, finaliser la validation du compte marchand et générer une clé secrète Live `sk_live_…`. Configurer le webhook Live avec le secret de signature `whsec_…`. L’API PRO utilise `https://api.geniuspay.ci/v2`; aucune clé Sandbox n’est acceptée par les Edge Functions de production.
6. Dans Supabase **Edge Functions → Secrets**, ajouter `GENIUSPAY_SECRET_KEY`, `GENIUSPAY_API_BASE` (`https://api.geniuspay.ci/v2`), `GENIUSPAY_WEBHOOK_SECRET` (`whsec_…`), `APP_ORIGIN` et `SUBSCRIPTION_REMINDERS_SECRET`. `APP_ORIGIN` est l’origine HTTPS publique exacte du site, sans chemin. Les valeurs de `GENIUSPAY_SECRET_KEY` et `GENIUSPAY_WEBHOOK_SECRET` sont fournies par GeniusPay. Les variables Supabase `SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY` sont fournies à l’environnement Edge par Supabase. Ajouter `RESEND_API_KEY` et `RESEND_FROM_EMAIL` uniquement si les rappels par e-mail sont souhaités.
7. Déployer les Edge Functions `geniuspay-checkout`, `geniuspay-webhook` et `subscription-reminders` avec Supabase CLI. `supabase/config.toml` active la vérification JWT du checkout et la désactive pour le webhook/rappels, qui vérifient respectivement la signature GeniusPay ou le secret interne.
8. Dans GeniusPay **Intégration → Webhooks**, définir l’URL `https://xvhhdgkxmfdmoggwkpbv.supabase.co/functions/v1/geniuspay-webhook` et choisir les événements Live transaction.completed, transaction.failed, transaction.cancelled, transaction.pending et transaction.processing.
9. Publier le site statique et vérifier que `supabase-config.js` contient uniquement l’URL du projet et la clé publishable. **Ne placez jamais** `GENIUSPAY_SECRET_KEY`, `GENIUSPAY_WEBHOOK_SECRET`, `SUBSCRIPTION_REMINDERS_SECRET`, une clé Resend ou `SUPABASE_SERVICE_ROLE_KEY` dans le code navigateur.
10. Ouvrir **Créer mon espace**, puis créer la première boutique et sélectionner une offre. Le paiement peut ensuite être lancé depuis **Offre & abonnement**. Seul un paiement confirmé dans le délai active l’abonnement.

### Test du parcours complet

1. Dans un projet Supabase de test, créer un nouveau compte et sa première boutique. Vérifier que l’offre choisie est affichée et que l’essai commence à la création de la boutique.
2. Créer une deuxième boutique avec le même compte. Vérifier que la date d’essai et l’offre ne sont pas réinitialisées.
3. En production, choisir une formule payante, vérifier le montant en XOF sur le checkout hébergé GeniusPay puis terminer un paiement réel de faible montant.
4. Dans Supabase **Edge Function Logs** et GeniusPay **Webhooks → Historique de livraison**, vérifier le webhook, la réponse HTTP réussie et l’absence de clés ou secrets dans les journaux. Vérifier dans l’application que le statut devient actif après actualisation.
5. Tester également une transaction échouée ou annulée : l’abonnement ne doit pas être activé. Réexécuter/délivrer le même webhook : il ne doit pas prolonger deux fois l’abonnement.
6. Utiliser `supabase/local-test.sql` dans une base locale pour vérifier l’expiration, l’idempotence et la vérification manuelle d’un succès tardif; ces cas ne déclenchent pas de vrai paiement GeniusPay.
7. Dans un projet Supabase de test, vérifier qu’un compte dont l’essai est expiré peut consulter ses données, mais qu’une tentative d’écriture est refusée jusqu’à confirmation d’un paiement.
8. Dans un projet de test, raccourcir `trial_ends_at` ou `current_period_ends_at` à une date passée. Vérifier que le gérant et ses employés voient les données en lecture seule et que l’API refuse les écritures avec `STOKMO_SUBSCRIPTION_EXPIRED`. Remettre ensuite une période future et vérifier que l’accès en écriture revient.
9. Avec plusieurs boutiques dans un compte de test, passer à Solo. La boutique la plus ancienne reste modifiable; les autres affichent **Verrouillée (hors quota)** et leurs écritures échouent avec `STOKMO_SHOP_LOCKED_DOWNGRADE`. Le renouvellement ou le choix d’une formule adaptée restaure leur accès.
10. Vérifier qu’aucun nouveau paiement n’est possible pendant l’essai ou l’abonnement lorsqu’il reste plus de 7 jours. Dans les 7 derniers jours, le choix d’une formule et le renouvellement redeviennent disponibles. Dans un compte de test proche de son échéance, exécuter manuellement `subscription-reminders` avec son secret et vérifier la déduplication des notifications.

### Compte et test SQL local

Un script SQL seul ne peut pas créer proprement un utilisateur Supabase Auth avec un mot de passe de connexion : évitez d’insérer directement dans `auth.users`. Pour créer un compte local de test sans UUID à copier :

1. Ouvrez Supabase Studio local (`http://127.0.0.1:54323`), puis **Authentication → Users → Add user**.
2. Créez `stokmo.test@example.com` avec un mot de passe choisi par vous et confirmez l’adresse si l’interface le demande.
3. Connectez-vous à Stokmo local avec ce compte et créez sa première boutique.
4. Dans l’éditeur SQL local, ouvrez et exécutez [`supabase/local-test.sql`](./supabase/local-test.sql). Le script retrouve le compte par son adresse, crée si nécessaire une deuxième boutique, puis vérifie l’expiration, les quotas Solo, le verrouillage hors quota, le refus d’un paiement anticipé, l’idempotence du webhook et la mise en vérification d’un succès tardif.

Le script utilise une transaction qui se termine par `ROLLBACK` : aucune modification de test n’est conservée. Exécutez-le uniquement sur votre base locale de test, jamais sur une base contenant des données réelles. Il ne simule pas un vrai paiement. Les Edge Functions livrées sont verrouillées sur GeniusPay Live; ne leur configurez pas de clé Sandbox.

La migration `supabase/migrations/20261112100000_geniuspay_pro_billing.sql` conserve les données SasPay historiques et ajoute les fonctions GeniusPay idempotentes, le contrôle des montants/devise, la règle de renouvellement dans les 7 derniers jours et la vérification manuelle des succès tardifs.

Pour traiter un succès GeniusPay tardif, un administrateur vérifie d’abord la transaction dans GeniusPay, puis consulte la file dans **SQL Editor** :

```sql
select payment_id, owner_id, provider_transaction_id, amount_xof, created_at
from public.geniuspay_payment_reviews
where review_status = 'open'
order by created_at;
```

Après vérification, appeler `public.resolve_late_geniuspay_payment(payment_id, 'activated')` uniquement si le paiement est authentiquement réussi et n’a pas été remboursé. Après avoir effectué le remboursement dans GeniusPay, appeler la même fonction avec `'refunded'`. Tant que la vérification reste ouverte, le client voit l’avertissement et ne peut pas lancer un autre paiement.

## Fonctionnement et données

La démo conserve ses données dans `localStorage`; elle ne se synchronise pas avec le compte en ligne. Le choix de formule avant inscription est mémorisé temporairement dans `sessionStorage`, associé à l’adresse saisie, puis supprimé après la création de la première boutique ou la déconnexion. Aucun état d’abonnement réel n’est pris depuis le stockage du navigateur : il est relu depuis Supabase. Les boutiques en ligne utilisent Supabase et Realtime. Les lectures cloud sont paginées par lots de 500. Les ventes sont idempotentes, les remises sont plafonnées au sous-total, et la caisse conserve l’ouverture, la clôture et l’identité de l’employé.

Les règles RLS limitent les boutiques à leurs membres. Les coûts d’achat, les achats, l’équipe, l’historique complet de caisse et les bénéfices restent réservés au patron. Les mots de passe employés sont stockés sous forme de hash et vérifiés côté serveur. Les modifications de facturation sont réservées aux fonctions SQL sécurisées et aux Edge Functions. Des triggers et des politiques restrictives vérifient l’état d’abonnement, les quotas et les boutiques hors quota; les lectures restent autorisées en mode lecture seule.

Dans **Produits**, le patron peut modifier, archiver et réactiver un produit sans supprimer son historique. Les ventes en espèces nécessitent une caisse ouverte. Les arrivages et ventes passent par des fonctions SQL transactionnelles. L’import local reste optionnel et ne peut être effectué qu’une fois par boutique.

Si l’inscription affiche **Error sending confirmation email**, vérifier **Authentication → SMTP Settings**, l’adresse/domaine d’expédition, les journaux d’authentification et les limites d’envoi. Un message de demande de renvoi signifie que Supabase a accepté la demande, pas que le courriel a été livré.

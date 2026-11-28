# YouTube Music → Discord Rich Presence & Listen Together

Affiche automatiquement ce que vous écoutez sur **YouTube Music** directement sur votre profil **Discord** (statut *« Écoute … »*, pochette d'album, barre de progression en temps réel, boutons cliquables) et permet d'écouter en synchronisation avec vos amis (**Listen Together**).

---

## Pour un ami (installation Windows en 2 minutes, sans Node.js)

1. Téléchargez le pack prêt à l'emploi (`ytm-discord-rpc-windows.zip`) depuis la dernière release :
   👉 https://github.com/Rydesss/ytm-discord-rpc/releases/latest
2. Dézippez le dossier où vous voulez.
3. Double-cliquez sur **`1-Lancer-Bridge.bat`** (ou **`2-Activer-Demarrage-Auto-Windows.bat`** pour qu'il démarre automatiquement et silencieusement avec Windows).
4. Dans **Brave / Chrome / Edge**, ouvrez `brave://extensions` (ou `chrome://extensions`), activez le **Mode développeur**, cliquez sur **Charger l'extension non empaquetée**, puis sélectionnez le sous-dossier **`extension/`**.
5. Ouvrez [music.youtube.com](https://music.youtube.com) et lancez un morceau !

---

## Déployer le serveur Listen Together gratuitement (0 € sur Render)

Pour écouter ensemble avec vos amis sur Internet (y compris via le bouton Discord **Écouter ensemble**) :

1. Cliquez sur le bouton / lien de déploiement Render gratuit (aucune carte bancaire requise) :
   👉 https://render.com/deploy?repo=https://github.com/Rydesss/ytm-discord-rpc
2. Une fois le déploiement terminé (~1 min), récupérez votre URL (`https://votre-app.onrender.com`).
3. Dans la popup de l'extension → **Paramètres avancés** :
   - **Serveur Listen Together (WebSocket)** : `wss://votre-app.onrender.com`
   - **URL publique des liens** : `https://votre-app.onrender.com`

*(Astuce : vos amis qui veulent uniquement rejoindre votre session n'ont même pas besoin d'installer l'extension — le lien ouvre un lecteur web YouTube synchronisé sur `/room/CODE`.)*

---

## Architecture du dépôt

- `extension/` — Extension navigateur Chromium Manifest V3 (Chrome, Edge, Brave, Opera, Vivaldi).
- `bridge/` — Pont local léger (sans dépendance npm) entre l'extension et Discord Desktop (`\\.\pipe\discord-ipc-0`), compilable en `.exe` autonome via `node bridge/build-exe.mjs`.
- `server/` — Serveur WebSocket **Listen Together** + page web de secours (`/room/:code`).

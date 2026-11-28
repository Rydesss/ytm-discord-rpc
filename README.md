# YouTube Music → Discord Rich Presence & Listen Together

Affiche automatiquement ce que vous écoutez sur **YouTube Music** directement sur votre profil **Discord** (statut *« Écoute … »*, pochette d'album, barre de progression en temps réel, boutons cliquables) et permet d'écouter en synchronisation avec vos amis (**Listen Together**).

---

## Installation « Zéro Technique » (2 clics, sans Node.js)

1. **Extension navigateur** :
   - Installez l'extension depuis le Chrome Web Store *(ou téléchargez [`ytm-discord-rpc-windows.zip`](https://github.com/Rydesss/ytm-discord-rpc/releases/latest) et chargez `extension/` dans `brave://extensions` / `chrome://extensions`)*.
   - Dès l'installation, une page de bienvenue s'ouvre automatiquement dans votre navigateur.
2. **Pont Windows (`YTM-Discord-Bridge.exe`)** :
   - Téléchargez directement le fichier unique :
     👉 https://github.com/Rydesss/ytm-discord-rpc/releases/latest/download/YTM-Discord-Bridge.exe
   - Double-cliquez dessus : il s'installe tout seul dans `%LOCALAPPDATA%\YTM-Discord-Bridge\`, s'ajoute au démarrage silencieux de Windows, et connecte votre Discord automatiquement.
3. Ouvrez [music.youtube.com](https://music.youtube.com) et lancez un morceau !

---

## Serveur Listen Together (déjà configuré gratuitement)

L'extension est **déjà préconfigurée** avec le serveur en ligne sur Render (`https://ytm-listen-together.onrender.com`) : le bouton Discord **Écouter ensemble** fonctionne immédiatement entre amis sans rien régler !
*(Vos amis qui veulent uniquement rejoindre votre session n'ont même pas besoin d'installer l'extension — le lien ouvre directement le lecteur web YouTube synchronisé sur `/room/CODE`.)*

*(Optionnel)* Si vous voulez héberger votre propre serveur Render gratuit (0 €, sans carte bancaire) :
1. Déployez en 1 clic : 👉 https://render.com/deploy?repo=https://github.com/Rydesss/ytm-discord-rpc
2. Dans la popup de l'extension → **Paramètres avancés**, indiquez votre URL en `wss://...` et `https://...`.

---

## Architecture du dépôt

- `extension/` — Extension navigateur Chromium Manifest V3 (avec page d'accueil `welcome/` et bannière d'installation rapide).
- `bridge/` — Pont local léger (sans dépendance npm) entre l'extension et Discord Desktop (`\\.\pipe\discord-ipc-0`), compilé en `YTM-Discord-Bridge.exe` auto-installable via `node bridge/build-exe.mjs`.
- `server/` — Serveur WebSocket **Listen Together** + page web de secours (`/room/:code`).

# Riff Discord Controls

Panneau de lecture de [Riff](https://github.com/rootscripts/riff) dans Discord, via un plugin Vencord. Contrôle la lecture, le volume, le shuffle et le loop (boucle) directement depuis l'UI de Discord.

## Fonctions

- Panneau compact au-dessus du panneau de compte (comme SpotifyControls) : couverture, titre, artiste, album, chronos, barre de progression.
- Play/pause, précédent, suivant, volume, shuffle.
- **Loop** : active/désactive la boucle de Riff. L'icône est colorée quand la boucle est active, et l'état reste synchronisé.
- Polling à 500 ms côté Riff et Discord, avec invalidation après 5 s de silence ; le panneau revient automatiquement quand la communication repart.
- **Mise à jour automatique** : vérifie les releases GitHub au démarrage puis toutes les 6 h. Si une version plus récente existe, une icône de téléchargement apparaît ; le clic lance l'installeur mis à jour en silencieux et indique de redémarrer Discord et Riff.

## Installation

1. Télécharge le dernier `RiffDiscordControls-Setup-x.y.z.exe` dans la section Releases.
2. Lance-le. L'installeur détecte le dossier de données de Riff (depuis `%LOCALAPPDATA%\Riff\config.json`), installe le plugin Riff, l'active dans `plugins.json`, copie le plugin Vencord dans `%APPDATA%\Vencord\src\userplugins\riffControls` et recompile Vencord.
3. Redémarre Riff puis Discord.

Prérequis : Riff et une installation Vencord depuis les sources (`%APPDATA%\Vencord`). L'installeur a besoin de Node.js/pnpm et des dépendances Vencord pour la compilation intégrée ; si Vencord n'est pas installé, le panneau Discord ne sera pas installé.

## Utilisation

- **Loop** : clique sur l'icône boucle dans le panneau. Riff passe en répétition et l'icône reste colorée.
- **Mise à jour** : clique sur l'icône de téléchargement si elle est affichée. L'installeur téléchargé se lance silencieusement et remplace les plugins ; redémarre Discord et Riff.

## Dépannage

- Panneau absent : vérifie que le plugin Riff est activé (fichier `plugins.json` dans le dossier de données de Riff) et le plugin Vencord activé dans Vencord, que Riff est lancé, et que le port 52731 n'est pas occupé. Le panneau réapparaît automatiquement quand la communication revient.
- Mise à jour non détectée : vérifie la connexion et que les releases existent. L'API GitHub est limitée à 60 requêtes/heure par IP sans token.
- Le panneau se cache après 5 min de pause (comportement existant) ; il revient à la lecture.
- Le bridge écoute uniquement sur `127.0.0.1` : ne l'expose pas sur le réseau.

## Développement

- `src/riffControls/` : plugin Vencord (React + natif côté main process, dont l'updater).
- `src/riff-discord-controls.js` : plugin Riff (polling HTTP vers le bridge Vencord).
- `scripts/build-vencord.ps1` : compile Vencord avec le plugin.
- `build.ps1` : construit l'installeur NSIS (`dist/RiffDiscordControls-Setup-x.y.z.exe`).
- Incrémenter la version à chaque release : `installer.nsi` (`APP_VERSION`), `build.ps1` (nom du .exe), `src/riffControls/index.tsx` (`VERSION`), `src/riff-discord-controls.js` (`@version`).

Build :

```powershell
pwsh ./build.ps1
```

Requiert NSIS (`makensis.exe`) et une installation Vencord source avec ses dépendances.

## Licence

GPL-3.0-or-later. Voir `LICENSE`.
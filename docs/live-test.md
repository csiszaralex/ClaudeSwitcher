# A tulajdonos élő tesztje

Ez a fájl a tulajdonos élő tesztjének egyetlen otthona. A mostani változata mindent lefed, ami a v0.16.0 (az utolsó teljes élő teszt, 2026-11-20) óta jött: a #59 és a #101 közötti PR-okat, a v0.40.0-ig. Egy menet, sorrendben, a `P:\08_Apps\cs-spike` tesztprojektben. A szabályok része (R szakasz) a szabályok tervének (`docs/superpowers/specs/2026-12-03-rules-design.md`) korábbi 7. fejezete, ide költöztetve.

Minden lépésnél: **Teendő**, aztán **Elvárt**. Ha valami eltér, írd meg a lépés számát, mit láttál, és a napló idevágó sorát (lásd a Visszajelzést a végén). A „lista” a gyorsbillentyűvel (alapból Shift+Alt+Space) nyíló ablak, a kód és a régebbi szövegek overlaynek is hívják.

**Félreállás.** Ahol egy lépés azt írja, hogy „küldd el, és állj félre”: a prompt elküldése után azonnal kattints egy másik alkalmazásra (például a böngészőre), és maradj ott, amíg a lépés mást nem kér. Ha a VS Code van elöl a session tabjával, amikor a session végez, a tab egy másodperc után megnyitottnak számít, és a ✓ zöld helyett kék lesz.

**Ha az agent mást futtat.** A parancsot kérő promptoknál az agent néha átírja vagy kiegészíti a parancsot. Ilyenkor tagadd meg a kérést (VS Code-ban vagy D-vel), és kérd újra: „Pontosan ezt futtasd, semmi mást.”

A szabályok részének mérési pontjai (a terv és a `docs/design.md` ezekre L1 és L6 között hivatkozik):

- **L1:** egy kérés, amelyre a géped ask szabálya (`Bash(git commit *)`) kérdez, átmegy az app szabállyal is (a panel A gombjával már láttad, hogy átmegy).
- **L2:** egy deny szabály ugyanarra a parancsra: eljut-e a kérés az apphoz egyáltalán, és ha az app engedélyezi, lefut-e (nem szabad).
- **L3:** egy heredoc üzenetű `git commit` sor nélkül megy át, és beleszámít a soron a `szabály` címkébe.
- **L4:** a session regiszterbeli `cwd`-je `cd sub` és `/cd` után: marad-e az indító mappa.
- **L5:** a szabályok fülön a `settings.local.json`-ba felvett szabály újraindítás nélkül hat a futó sessionre.
- **L6:** a Ctrl+, magyar billentyűzeten megnyitja a beállításokat, az R a sor projektjének szabályait.

## Előkészítés

1. **Teendő:** telepítsd a v0.40.0-t. A telepített app maga is felajánlja („Frissítés elérhető”, **Frissítés most**), vagy a tray menüben **Frissítés keresése most**; ha egyik sem, a GitHub release-ből a `ClaudeSwitcher-Setup-0.40.0.exe`. **Elvárt:** a lista állapotsorának jobb szélén `0.40.0 · lista frissítve: …`. A Start menü parancsikonján a logó egy arany, lekerekített négyzet sötét ⇄ jellel, a tray ikon éles (nem homályos) pötty.
2. **Teendő:** nyisd meg a naplót (tray, **Napló megnyitása**) egy olyan szerkesztőben, amely újratölti a változást, és ne a cs-spike VS Code-ablakában. **Elvárt:** a futás egyik első sora `[claudeswitcher] start: version 0.40.0, packaged, electron …`.
3. **Teendő:** tray, jobb klikk, **Állapot**. **Elvárt:** csak olvasható sorok, ebben a sorrendben:
    - „Daemon: fut (pid N), újraindítások eddig: 0”;
    - „Folyamatfigyelés: natív” (ha „Folyamatfigyelés: PowerShell (tartalék)”, írd meg);
    - „Integráció: telepítve, a token egyezik”;
    - „Utolsó hook: …” és „Utolsó beolvasás: egy percen belül”;
    - „Claude Code: …” a látott verziókkal;
    - „Indítás óta: eldobott rekord …, ismeretlen értesítés …, új verzió …, nyugtázatlan döntés …, lezárt kérés …, itt lejárt vagy átadott …”. Jegyezd fel a számokat, az 52. lépés az „itt lejárt vagy átadott” növekedését nézi.
4. **Teendő:** a tray menüben nézd meg a kapcsolókat. A teszthez ez kell: **Induljon el bejelentkezéskor**, **Elrejtés az utolsó döntés után**, **Ugrás a pontos Claude-tabra**, **Értesítés engedélykérésnél**, **Frissítések keresése**, **A csomag keretének lekérése** bekapcsolva, **Értesítés, ha egy session végzett** kikapcsolva (ezek az alapértékek). Jegyezd fel, ami eltért, és állítsd így. Nézd meg azt is a beállítások ablakában (**Beállítások…**), mi a **Nyelv**, és hogy be van-e pipálva a **Keret kijelzése terminálos sessionökből**. **Elvárt:** a Takarításnál ezekre állítod vissza.
5. **Teendő:** mentsd el, ami már megvan: az `app-rules.json`, és a cs-spike két projektfájlja, ha léteznek. Egy külön PowerShell-ablakban (ezt használd a teszt összes parancsához, ne a teszt-CLI terminálját):
    ```powershell
    $d = "$env:APPDATA\@claudeswitcher\desktop"
    $c = "P:\08_Apps\cs-spike\.claude"
    foreach ($f in "$d\app-rules.json", "$c\settings.json", "$c\settings.local.json") { if (Test-Path $f) { Copy-Item $f "$f.bak" } }
    ```
    **Elvárt:** a meglévő fájlok mellett ott a `.bak` másolatuk; a Takarításnál ezekből állítod vissza.
6. **Teendő:** a `P:\08_Apps\cs-spike` most nem git repó; a commit tesztekhez futtasd benne:
    ```powershell
    cd P:\08_Apps\cs-spike
    git init
    ```
    **Elvárt:** a `git status` a mappában működik. (A szabályok részének tesztcommitjai üresek, `--allow-empty`.)
7. **Teendő:** a teszt alatt ne fusson más Claude Code session. Más projektek VS Code-ablakai nyitva maradhatnak, de bennük ne dolgozzon és ne végezzen session, mert a tray színét, a sorrendet és az előre kijelölt sort is befolyásolják. Ha egy mégis fut, jegyezd fel a nevét, és hagyd figyelmen kívül a sorát. Legyen kéznél egy böngésző (a félreálláshoz, és a 74. lépésben egy videóhoz). A VS Code `window.title` beállítása maradjon az alapértelmezett (a cím mutatja az aktív tabot). **Elvárt:** a listában csak a teszt sessionjei futnak.
8. **Teendő:** nyisd meg VS Code-ban a `P:\08_Apps\cs-spike` mappát egy új ablakban (a cs-spike-nak ez az egyetlen ablaka), és nyiss benne két Claude Code tabot (a bővítményben). Az elsőben küldd el: `/rename teszt-A`, a másodikban: `/rename teszt-B`. Ha a Claude Code-od nem ismeri a `/rename`-et, küldj egy rövid első promptot („Szia, ez egy teszt.”), és a továbbiakban a generált neveket használd a teszt-A és a teszt-B helyett. **Elvárt:** a listában két sor teszt-A és teszt-B névvel; kijelölve az állapotsor bal oldalán `VS Code` (nem piros), a mappa `P:\08_Apps\cs-spike`.
9. **Teendő:** nyiss egy Windows Terminal ablakot PowerShell-lel, és indíts benne egy terminálos sessiont:
    ```powershell
    cd P:\08_Apps\cs-spike
    claude
    ```
    Benne: `/rename teszt-CLI`. **Elvárt:** a listában egy teszt-CLI sor; kijelölve az állapotsorban `CLI`.
10. **Teendő:** ha bármelyik teszt soron zöld ✓ áll, jelöld ki és nyomj Entert (a sessionhöz ugrik). **Elvárt:** a három teszt sor ○ (Tétlen) vagy kék ✓; zöld ✓ nincs.

## A. A lista, a sorrend és a tray színei

11. **Teendő:** semmi; nézd a tray ikont, és vidd fölé az egeret. **Elvárt:** szürke pötty, a tooltip „ClaudeSwitcher”.
12. **Teendő:** a teszt-A-ban küldd el, és állj félre:
    ```text
    Írj egy kb. 600 szavas novellát egy világítótoronyról. Eszközt ne használj.
    ```
    Írás közben nyisd meg a listát, jelöld ki a teszt-A-t, aztán Esc. **Elvárt:** írás közben a teszt-A sora ◐ („Dolgozik”), a tray kék, a tooltip „ClaudeSwitcher: 1 dolgozik”. Az állapotsor bal oldalán a forrás után a fő agent modellje és gondolkodási szintje, például `VS Code · Opus 5.5 · high` (a modell rövid nevével; a tooltipje a teljes nevet adja). Ha a session még nem válaszolt, csak a forrás látszik. Amikor végzett: zöld ✓ („Épp végzett”), a tray zöld, a tooltip „ClaudeSwitcher: 1 végzett”.
13. **Teendő:** amint a teszt-A végzett, a teszt-B-ben küldd el ugyanezt a promptot, és állj félre. Amikor a teszt-B is végzett, nyisd meg a listát. **Elvárt:** két zöld ✓; felül a teszt-A (amelyik korábban végzett), és a lista nyitáskor azt jelöli ki. A tooltip „ClaudeSwitcher: 2 végzett”. Esc.
14. **Teendő:** a teszt-B-ben küldd el, és állj félre:
    ```text
    Futtasd pontosan ezt a parancsot, és semmi mást ne fűzz hozzá: node -e "require('fs').writeFileSync('lt-1.txt', 'x')"
    ```
    **Elvárt:** a tray narancs pötty zöld gyűrűvel (a teszt-A végzése még nem látott), a tooltip „ClaudeSwitcher: 1 session vár rád, 1 végzett”. Jön egy toast: címe „teszt-B engedélyt kér”, szövege `Bash: node -e …`. Kattints a toastra: a lista megnyílik, a teszt-B kijelölve. A sorrend: felül a narancs ● teszt-B, alatta a zöld ✓ teszt-A, alul a teszt-CLI.
15. **Teendő:** nézd meg a panelt (ne dönts még), és vidd az egeret a „Engedélyezés szabállyal” doboz gombjai fölé. **Elvárt:** a fejléc „Engedélyt kér”; alatta a forrás sora: `VS Code · …` és a `P:\08_Apps\cs-spike` mappa; az állapotsor bal oldala üres, amíg a panel látszik. A gombok egy sorban: `A Engedélyezés`, `D Tiltás`, aztán egy szürke doboz, fölötte a címe, „Engedélyezés szabállyal”, benne `S Session`, `P Projekt`, `G Gép`, `I Itt mindig`; a doboz után egy kis „Szabályok…” link. Ha a Claude Code javasolt szabályt, az S, P, G, I betűje fordított, narancs hátterű. A tooltipek első sora: „Sessionszabály: csak ebben a sessionben érvényes, amíg az véget nem ér, és nem kerül fájlba.”, „Projektszabály: csak ebben a projektben (.claude/settings.local.json).”, „Gépszintű szabály: minden projektre és sessionre érvényes (~/.claude/settings.json).”, a második sor a javasolt szabály.
16. **Teendő:** nyomd meg az A-t. **Elvárt:** a lista eltűnik (az **Elrejtés az utolsó döntés után** be van kapcsolva), a VS Code-ban a kérdés eltűnik, létrejön a `lt-1.txt`. Hamarosan a teszt-B újra zöld ✓.
17. **Teendő:** a trayben kapcsold be az **Értesítés, ha egy session végzett** pontot. A teszt-CLI-ben küldd el, és állj félre:
    ```text
    Írj egy négysoros verset a tengerről. Eszközt ne használj.
    ```
    Utána kapcsold vissza ki a pontot. **Elvárt:** a végzéskor toast „teszt-CLI végzett”, a szövege a válasz eleje. A teszt-CLI sora zöld ✓.

## B. Ugrás a sessionhöz, és mikor számít egy végzés látottnak

A kiinduló állapot: a teszt-A, a teszt-B és a teszt-CLI zöld ✓, a cs-spike VS Code-ablakában a teszt-B tabja az aktív (oda írtál utoljára).

18. **Teendő (egy rövid pillantás):** Alt+Tab a cs-spike VS Code-ablakára, és fél másodpercen belül vissza a böngészőre. Nyisd meg a listát, aztán Esc. **Elvárt:** a teszt-B ✓ zöld maradt (egy másodpercnél rövidebb pillantás nem számít megnyitásnak).
19. **Teendő:** Alt+Tab a VS Code-ra, maradj rajta a teszt-B tabjával legalább 2 másodpercig, aztán vissza a böngészőre. Nyisd meg a listát. **Elvárt:** a teszt-B ✓ kék („Végzett, már megnyitottad”), a teszt-A és a teszt-CLI zöld, a tray zöld. Esc.
20. **Teendő (ugrás közben elöl lévő tab):** a teszt-B-ben küldd el, és állj félre:
    ```text
    Írj egy négysoros verset a hegyekről. Eszközt ne használj.
    ```
    Amikor a teszt-B végzett (zöld ✓), nyisd meg a listát, jelöld ki a teszt-A-t, és Enter. Várj 2 másodpercet, és nyisd meg újra a listát. **Elvárt:** a VS Code előjön, előbb még a teszt-B tabjával, aztán átvált a teszt-A tabjára. A listában a teszt-A ✓ kék, a teszt-B ✓ zöld maradt (csak az ugrás alatt látszott). A kijelölés nem a teszt-A-n áll, hanem a legrégebben végzett zöld ✓-es soron, a teszt-CLI-n. Ha a teszt-A-n áll, írd meg. A naplóban `[focus] session …: window by … in N ms` és `[focus] the tab of session … was in front N ms after the jump`; írd meg, mi áll a `by` után, és a két ms értéket. Esc.
21. **Teendő (gyors újranyitás, ugyanarra a tabra):** a teszt-A tabja most elöl van. Nyisd meg a listát, jelöld ki a teszt-A-t, Enter, és fél másodpercen belül nyomd meg újra a gyorsbillentyűt. **Elvárt:** a lista megnyílik és nyitva marad, nem zárul be magától. A naplóban vagy nincs tab URI sor, vagy `[focus] tab focus URI not sent: the overlay is open again` (vagy `… the tab is in front already`). Esc.
22. **Teendő (gyors újranyitás, másik tabra):** nyisd meg a listát, jelöld ki a teszt-B-t, Enter, és azonnal nyomd meg újra a gyorsbillentyűt. **Elvárt:** két eset jó. Vagy a lista nyitva marad, és a naplóban `[focus] tab focus URI not sent: the overlay is open again` (ilyenkor a teszt-B tabja szándékosan nem vált elő); vagy a lista bezárul, mert a VS Code már átváltott a teszt-B tabjára (a README szerint kb. fél másodpercig ez megtörténhet). Hiba, ha a lista bezárul, és a teszt-B tabja mégsem jön elő. Írd meg, melyik történt.
23. **Teendő (nyomva tartott Enter):** a VS Code-ban kattints a teszt-A tabjának üres beviteli mezőjébe. Nyisd meg a listát, jelöld ki a teszt-B-t, és tartsd lenyomva az Entert 2 másodpercig, aztán engedd fel. **Elvárt:** egyetlen ugrás (a naplóban egy `[focus] session …: window by …` sor), a VS Code a teszt-B tabján. Egyik Claude-tab beviteli mezőjébe sem kerül új sor, és nem megy el üres prompt: az Enter nem jut át a VS Code-ba.
24. **Teendő:** nyisd meg a listát, jelöld ki a teszt-CLI-t (zöld ✓), és Enter. **Elvárt:** a Windows Terminal ablaka jön előre (a pontos tab nem, ha több van), a naplóban `[focus] session …: window by terminal in N ms`. A listában a teszt-CLI ✓ kék.
25. **Teendő:** nyisd meg a listát, jelöld ki a teszt-A-t (nincs kérése), és nyomd meg a Tabot. **Elvárt:** ugyanúgy ugrik, mint az Enter, a felengedéskor.

## C. Betekintés, keresés, billentyűsúgó

26. **Teendő:** a listában jelöld ki a teszt-A-t, és nyomd meg a Szóközt. Görgess a nyilakkal, a PageUp/PageDown és a Home/End billentyűvel, aztán Szóköz. **Elvárt:** a lista helyén a teszt-A beszélgetése: fejléce „teszt-A beszélgetése”, mellette az állapota és a mappája; a promptjaid és a válaszok, legalul a legújabb. Az állapotsorban „Vissza: Szóköz vagy Esc · Ugrás: Enter”. A Szóköz után újra a lista, a teszt-A kijelölve. Ha van a listában zöld ✓-es sor, jelöld ki, és nyomj kétszer Szóközt: a visszatéréskor a ✓ kék, és ha más zöld ✓ nincs, a tray zöldje is eltűnik.
27. **Teendő (a betekintés kérés sávja):** a teszt-B-ben küldd el, és állj félre:
    ```text
    Futtasd pontosan ezt a parancsot, és semmi mást ne fűzz hozzá: node -e "require('fs').writeFileSync('lt-2.txt', 'x')"
    ```
    Nyisd meg a listát (a teszt-B kijelölve), és Szóköz. Nyomd meg az A-t. Aztán Szóköz, majd D, írd be: `élő teszt, ne futtasd`, és Enter. **Elvárt:** a betekintés alján egy sáv: „Döntésre vár:” után `Bash: node -e …`, a végén „Döntés: Szóköz”. Az A a betekintésben semmit nem tesz. A Szóköz után a panel látszik; a D után egy mező „Indoklás a sessionnek (nem kötelező)” felirattal; az Enter után a kérés eltűnik, a `lt-2.txt` nem jön létre, és a teszt-B-ben a Claude jelzi, hogy elutasítottad, az indoklással.
28. **Teendő (keresés):** nyisd meg a listát, nyomd meg a `/`-t, és írd be sorban: `teszt`, aztán töröld, és `cli`, aztán `spike`, végül `xyz`. Nyomj Entert az `xyz`-nél. Aztán Esc, és még egy Esc. **Elvárt:** a lista tetején egy mező „Session keresése…” felirattal, benne a kurzor. `teszt`: a három teszt sor a szokásos sorrendben, az első kijelölve. `cli`: csak a teszt-CLI (kis- és nagybetű nem számít). `spike`: mindhárom (a mappa neve is számít). `xyz`: „Nincs találat”, és az Enter nem tesz semmit. Az első Esc bezárja a keresést, a teljes lista visszajön, a kijelölés marad; a második Esc elrejti a listát.
29. **Teendő:** nyisd meg a listát, Ctrl+K, írd be: `tes`, Ctrl+K még egyszer, írj be egy `/` jelet, töröld. A nyíllal válaszd a teszt-A-t, és Enter. **Elvárt:** a Ctrl+K megnyitja a keresést, a második Ctrl+K csak a mezőben tartja a kurzort, a `/` a keresés része. Az Enter a felengedéskor a teszt-A-hoz ugrik, mint a során.
30. **Teendő:** nyisd meg a listát, nyomd meg a `?`-t, görgess a nyilakkal, aztán Esc. Nyomd meg újra a `?`-t, majd a `?`-t. **Elvárt:** a lista helyén „Billentyűk”, csoportjai: „A lista”, „Keresés”, „Betekintés”, „Döntési panel”, „Kérdés”. Az állapotsorban „Bezárás: ? vagy Esc”, a lista alján nincs `?` tipp. A lista csoportjában többek közt: „T” mellett „teendő jelölés: egyszeri, tartós, nincs”, „Shift+A” mellett „automatikus engedélyezés: 3 mp nyomva tartva be, egy nyomással ki”, „/ vagy Ctrl+K” mellett „keresés”, „Esc” mellett „elrejtés, a billentyű felengedésekor”. A döntési panelnél `A D S P G I`, „a gomb, amelyiken a betű áll”. Az Esc csak a súgót zárja be, a lista nyitva marad; a második `?` is bezárja.

## D. A döntési panel

31. **Teendő (git magyarázatok):** a teszt-A-ban küldd el, és állj félre:
    ```text
    Futtasd pontosan ezt az egy parancsot, és semmi mást ne fűzz hozzá: git status && node -e "require('fs').writeFileSync('lt-git.txt', 'x')" && git add lt-git.txt && git commit -m "lt git" && git log --oneline -1
    ```
    Nyisd meg a listát. **Elvárt:** a parancs fölött két kis, halvány szürke sor: `git add · Előkészíti a megadott változtatásokat a következő commithoz.` és `git commit · Egy új commitban rögzíti a változtatásokat.`; a `git status` és a `git log` nem kap sort. Engedd A-val: a commit létrejön.
32. **Teendő (veszélyes git hívás):** a teszt-A-ban küldd el, és állj félre:
    ```text
    Futtasd pontosan ezt, semmi mást: git commit --amend --allow-empty -m "lt amend"
    ```
    Nyisd meg a listát. **Elvárt:** a parancs fölött egy piros, feltűnő sor: „Veszélyes:” `git commit --amend` · „Átírja az utolsó commitot, vagyis a történetet.” Tagadd meg: D, aztán üres mezővel Enter.
33. **Teendő (a kijelölés visszatér a döntés után):** a teszt-B-ben küldd el, és állj félre:
    ```text
    Először írj egy kb. 400 szavas novellát egy vonatútról. Utána futtasd pontosan ezt a parancsot, semmi mást: node -e "require('fs').writeFileSync('lt-3.txt', 'x')"
    ```
    Azonnal nyisd meg a listát, jelöld ki a teszt-CLI-t, és várj, amíg megjön a kérés, közben ne nyúlj az egérhez és a billentyűzethez. Akkor nyomd meg az A-t. **Elvárt:** amikor a kérés megjön, a kijelölés a teszt-B-re ugrik. Az A után a kijelölés visszamegy a teszt-CLI-re, és a lista nyitva marad.
34. **Teendő (kék rögtön az engedélyezés után):** a trayben kapcsold ki az **Elrejtés az utolsó döntés után** pontot. A teszt-B-ben küldd el, és állj félre:
    ```text
    Futtasd pontosan ezt a parancsot, és semmi mást ne fűzz hozzá: node -e "require('fs').writeFileSync('lt-4.txt', 'x')"
    ```
    Amikor a teszt-B narancs, nyisd meg a listát, és A. Utána kapcsold vissza az **Elrejtés az utolsó döntés után** pontot. **Elvárt:** a lista nyitva marad; a teszt-B sora rögtön ◐ („Dolgozik”), nem szürke ○, amíg a session tovább dolgozik. A kijelölés a legfelső zöld ✓ sorra ugrik, ha van ilyen, különben marad.

## E. Kérdések és terv

35. **Teendő:** a teszt-A-ban küldd el, és állj félre:
    ```text
    Tegyél fel nekem egyszerre két kérdést az AskUserQuestion eszközzel. Az első: „Melyik gyümölcs?”, fejléce Gyümölcs, opciói alma és körte. A második: „Melyik szín?”, fejléce Szín, opciói piros és kék. Más eszközt ne használj.
    ```
    **Elvárt:** a teszt-A sora bordó ◉ („Kérdés, terv, űrlap vagy link vár rád”), a tray bordó, a tooltipben „kérdés, terv, űrlap vagy link vár”. A listában a panel fejléce „Kérdez”; fölül két fül, „○ Gyümölcs” és „○ Szín”, egyszerre egy kérdés látszik, alatta az opciók és legalul az „Egyéb (szabad szöveg)” mező.
36. **Teendő:** Tab (a fókusz az első opcióra, az almára kerül), aztán ↓, és Enter. A Szín kérdésnél nyomd meg az `1`-et. Aztán ←, és nyomd meg az `1`-et. Aztán Esc, nyomd meg a ↓-t, majd Tab. **Elvárt:** a Tab az opciókra visz (a lista kijelölése marad); a ↓ a körtére lép, az Enter kiválasztja (zöld), és a Szín kérdésre lép; a Gyümölcs fülön ✓. Az `1` a pirosat választja, a Szín fülön is ✓, de semmi nem megy el (szám, Szóköz vagy kattintás soha nem küld). A ← visszavisz a Gyümölcsre, az `1` almára vált. Az Esc után a nyilak újra a listát mozgatják; a Tab után a válaszok megmaradtak.
37. **Teendő:** a Gyümölcs kérdésnél állj az almára (ha kell, ↑/↓), és nyomd meg az Entert. **Elvárt:** mivel nincs több megválaszolatlan kérdés, az Enter elküldi a válaszokat; a teszt-A-ban a Claude az almát és a pirosat kapja. (Bármikor küldhet a Ctrl+Enter is, amint minden kérdésnek van válasza.)
38. **Teendő (ha kényelmes):** kapcsold a teszt-A-t terv módba, ahogy szoktad, és küldd el:
    ```text
    Tervezd meg, hogyan számolnád meg a cs-spike mappa .txt fájljait. Csak tervet adj.
    ```
    Nyisd meg a listát, a Tabbal lépj a „Jóváhagyás a VS Code-ban →” gombra, tartsd lenyomva az Entert, aztán engedd fel. A VS Code-ban utasítsd el a tervet, és kapcsold vissza a normál módot. **Elvárt:** bordó ◉, a panel „Tervet hagyatna jóvá”, a terv szövege egyszer, teljesen; gombok: `Ctrl+Enter Elutasítás visszajelzéssel` és „Jóváhagyás a VS Code-ban →”. Az Enter felengedésekor egyszer ugrik a VS Code-ba, és az Enter nem jut át oda.

## F. Automatikus engedélyezés (Shift+A)

39. **Teendő:** jelöld ki a teszt-B sorát, nyomd le a Shift+A-t, és egy másodperc után engedd fel. Aztán tartsd lenyomva 3 másodpercig. **Elvárt:** lenyomva a sor szövege helyén visszaszámlálás: „Automatikus engedélyezés bekapcsolása: még 3 mp, tartsd lenyomva”; a korai felengedés semmit nem változtat. A 3 másodperc után a soron zöld **auto 0** címke, a sor háttere nem változik; a naplóban `[claudeswitcher] auto-accept: on for session …`.
40. **Teendő:** a teszt-B-ben küldd el, és állj félre:
    ```text
    Futtasd két külön parancsként, egymás után, pontosan ezeket: node -e "require('fs').writeFileSync('lt-5.txt', 'x')" és node -e "require('fs').writeFileSync('lt-6.txt', 'x')"
    ```
    **Elvárt:** egyik kérés sem jelenik meg a listában, nincs toast, a tray nem narancs; mindkét fájl létrejön. A címke **auto 2**; a naplóban két sor: `[claudeswitcher] auto-accept: allowed Bash of session … (1 since the last own prompt)` és `(2 since the last own prompt)`, a parancs szövege nélkül.
41. **Teendő:** a teszt-B-ben küldd el: `köszi`. **Elvárt:** néhány másodpercen belül a címke **auto 0**, akár nyitva van a lista, akár nem; a naplóban `auto-accept: a new own prompt of session …; the count starts again`.
42. **Teendő:** a teszt-B-ben küldd el a 35. lépés kérdező promptját, és állj félre. **Elvárt:** a kérdést a mód nem engedi át: bordó ◉ a listában, a tray bordó. Válaszolj rá a listában.
43. **Teendő:** jelöld ki a teszt-B-t, és nyomd meg egyszer a Shift+A-t, tartsd lenyomva 3 másodpercig. Aztán nyisd meg a keresést (`/`), és nyomd meg benne a Shift+A-t. **Elvárt:** az első nyomásra a mód azonnal kikapcsol (eltűnik az `auto`), a nyomva tartás után sem kapcsol vissza; a naplóban `auto-accept: off for session …`. A keresőmezőben a Shift+A egy nagy A betű. Esc, Esc.

## G. Elengedett kérés (◆): az indítás

44. **Teendő:** a teszt-B-ben küldd el, és állj félre:
    ```text
    Futtasd pontosan ezt a parancsot, és semmi mást ne fűzz hozzá: node -e "require('fs').writeFileSync('lt-7.txt', 'x')"
    ```
    Jegyezd fel az időt, amikor a sor narancs lett. Ne dönts róla, és ne nyúlj a VS Code kérdéséhez: a H szakasz alatt telik el a kb. 10 perc. **Elvárt:** narancs ● teszt-B, a tray narancs.

## H. A beállítások ablak (a várakozás alatt)

45. **Teendő:** tray, **Beállítások…**. **Elvárt:** az ablak fejléce „Beállítások”, fölül két fül: „Beállítások” és „Szabályok”. A **Gyorsbillentyű** alatt: „A listában a ? megmutatja a billentyűket.” A „Claude Code-integráció” sora „Telepítve”.
46. **Teendő:** a **Nyelv** listában válaszd az **English**-t, nézd meg az ablakot és a tray menüt. Aztán válaszd **A rendszer nyelve** pontot. **Elvárt:** a lista elemei: „A rendszer nyelve”, „Magyar”, „English”. Az English után újraindítás nélkül angol az ablak, a tray menü („Open”, „Settings…”, „Status”, „Quit”) és a tooltip; a listában az állapotsor „checked: …”. A rendszer nyelve a Windows első olyan megjelenítési nyelvét veszi, amelyet az app ismer (magyart vagy angolt); írd meg, melyik lett. Végül állítsd vissza arra, ami a 4. lépésben volt.
47. **Teendő (saját nyelvi fájl):** **Nyelvi mappa megnyitása**. Másold le a mappában az `example.yml`-t `fr.yml` néven. Az `fr.yml`-ben írd át a `name:` sort erre: `name: "Próba"`, és a `tray.open` sort erre: `tray.open: "Nyisd ki (próba)"`. Mentsd, zárd be a beállítások ablakát, nyisd meg újra, és válaszd a **Próba** nyelvet. Nézd meg a tray menüt. Aztán állítsd vissza a nyelvet, rontsd el az `fr.yml`-t (törölj ki egy záró idézőjelet), mentsd, és nyisd meg újra a beállítások ablakát. **Elvárt:** a mappa a `%APPDATA%\@claudeswitcher\desktop\languages`, benne az `example.yml`. A **Próba** ott van a listában; kiválasztva a tray menü első pontja „Nyisd ki (próba)”, a többi angol (amit a fájl nem fordít, angolul jelenik meg). Az elrontott fájl után a **Próba** nincs a listában, a naplóban `[languages] skipped fr.yml: …` az okkal.
48. **Teendő (a csomag kerete):** előbb a listában nézd meg az állapotsor közepét, és vesd össze egy VS Code sessionben a `/usage` számaival. **Elvárt:** az app indulása után fél percen belül ott van a keret, terminálos session nélkül is, és 5 percenként frissül (a tooltip ideje lép). A beállítások ablakában **A lekérés gyakorisága** 2 és 60 perc között állítható, és szürke, ha **A csomag keretének lekérése** nincs bepipálva; kikapcsolva a tooltip ideje nem lép tovább. A végén állítsd vissza bekapcsoltra, 5 percre. A lekérés közben nem villan fel ablak, és nem jelenik meg idegen session a listában. A naplóban egyetlen `[usage] the plan usage was read with claude /usage` sor van. Aztán a terminálos kijelzés: ha a **Keret kijelzése terminálos sessionökből** nincs bepipálva, pipáld be. A teszt-CLI-ben küldd el: `/exit`, aztán indítsd újra ugyanott: `claude`, benne `/rename teszt-CLI`, és küldd el: `Mondj egy szót.` Nyisd meg a listát. **Elvárt:** a pipa után (Mentés nélkül) „A keret kijelzése bekapcsolva. Az újonnan indított terminálos sessionökben látszik.” A terminál alsó sorában az app sora: a modell, `5ó N% (ÓÓ:PP)` és `hét N%` (csak Pro és Max csomagnál, az első válasz után). A lista állapotsorának közepén `5 óra: N% (ÓÓ:PP) · hét: N%`, a tooltipje „A csomag kerete, utoljára lekérve: …”, és mondatokban, mikor nullázódik a két keret. Az állapotsor részei nem lógnak egymásra; ami nem fér ki, „…”-tal vágódik, a jobb oldal (verzió, lista frissítve) soha.
49. **Teendő:** a teszt-CLI-ben küldd el: `/exit`. Nyisd meg a listát. **Elvárt:** a teszt-CLI sora eltűnik; a keret értéke marad, és nem szürkül el, mert az app maga is lekéri. Szürke „(régi adat)” csak akkor lesz, ha két lekérésnyi ideje, de legalább 10 perce nem frissült, például internet nélkül. (Ha a 4. lépésben a pipa nem volt bent, a Takarításnál vedd ki.)
50. **Teendő:** tray, **Állapot**; aztán a naplóban keresd a `[perf]` és a `[diag]` sorokat. **Elvárt:** „Utolsó hook: egy percen belül”, a számlálók nőttek. A naplóban 10 percenként egy `[perf] period=… cpu=… user=… system=… core=…% loop=…% …` sor, mellette egy `[diag] dropped=… unknownTypes=… newVersions=… unacked=… closed=…` sor, ha a 10 percben volt mit számolni (a `closed=` után az okok, például `decided:3`).

Az integráció elavulását (#74) itt nem idézzük elő: csak a `~/.claude/settings.json` kézi átírásával lehetne. Felismerés a valóságban: a tray menüben megjelenik egy „Integráció elavult, telepítsd újra (…)” sor, zárójelben az okkal („rossz token”, vagy „N hiányzó hook”); a beállítások ablakában az integráció sora „Elavult, telepítsd újra (…)”, ugyanezzel az okkal; az **Állapot** sora „Integráció: telepítve, de a token nem egyezik” vagy „Integráció: elavult, telepítsd újra a beállításokban”. Ha az `env` érték nem objektum: „Elavult, javítsd kézzel a settings.json fájlt, majd telepítsd újra (az „env” érték nem objektum)”. A **Telepítés** megjavítja (az utóbbi esetben a kézi javítás után). A tray sor legfeljebb egy percen belül követi a fájl változását.

## I. Elengedett kérés (◆): a vége

51. **Teendő:** a 44. lépés ideje után kb. 9 perccel (540 másodperc) nézd a tray ikont. **Elvárt:** az ikon kb. másodpercenként villog a szokásos képe és egy piros pötty között, amelyen fehér felkiáltójel áll.
52. **Teendő:** 590 másodperc után nyisd meg a listát, vidd az egeret a teszt-B jele fölé, nyomd meg az A-t, és nézd meg az **Állapot** almenüt. Aztán Szóköz, és újra Szóköz. **Elvárt:** a villogás megszűnt; a teszt-B sora citromsárga ◆, a jel tooltipje „Itt már nem dönthető el: lejárt a döntési idő (590 mp), vagy átadtad. A VS Code-ban még dönthetsz.” A tray citromsárga (ha van zöld ✓ a listában, zöld gyűrűvel), a tooltipben „már csak a sessionben dönthető el”. A panel: „Itt már nem dönthető el. A VS Code-ban még dönthetsz.” és egy „Ugrás a VS Code-ba” gomb; az A semmit nem tesz. Az **Állapot** számlálóiban az „itt lejárt vagy átadott” eggyel nagyobb, mint a 3. lépésben. A betekintés sávjában „Döntés: VS Code-ban”.
53. **Teendő:** a listában Tab (a fókusz az „Ugrás a VS Code-ba” gombra kerül), tartsd lenyomva az Entert, aztán engedd fel. A VS Code-ban tagadd meg a kérést. **Elvárt:** a felengedéskor egyszer ugrik a teszt-B tabjára, az Enter nem jut át; a VS Code-ban a kérdés végig ott volt. A `lt-7.txt` nem jön létre. (A következő 10 perces `[diag]` sorban `closed=` után ott a `released:1`.)

## J. Sessionszabály (S)

54. **Teendő:** a teszt-B-ben küldd el, és állj félre:
    ```text
    Futtasd pontosan ezt a parancsot, és semmi mást ne fűzz hozzá: node -e "require('fs').writeFileSync('lt-8.txt', 'x')"
    ```
    A listában várj egy pillanatot, nyomd meg az S-t, nézd meg a szerkesztőt, és küldd el (Ctrl+Enter, vagy „Engedélyezés és a szabály felvétele”). Írd fel a szabály szövegét. **Elvárt:** a szerkesztő a Claude Code javaslatával nyílik (ha nincs javaslat, üres: írd be a parancsot `Bash(…)` alakban); a küldés után a parancs lefut. Egyik fájl sem változik: a `P:\08_Apps\cs-spike\.claude\settings.local.json` módosítási ideje ugyanaz, mint előtte.
55. **Teendő:** a teszt-B-ben küldd el ugyanezt a promptot még egyszer, és állj félre. **Elvárt:** ha a szabály illik erre a parancsra, sem a VS Code, sem a lista nem kérdez (a Claude Code a sessionszabályt a memóriájában tartja). Ha mégis kérdez, írd meg a szabály szövegével: ez a sessionszabály első élő mérése. (Ettől fogva a teszt-B ilyen parancsai kérdés nélkül is lefuthatnak, ezért a további kérések a teszt-A-ból jönnek.)

## K. Kész sor és kizárás (Delete = Backspace)

56. **Teendő:** a teszt-A-ban küldd el, és állj félre:
    ```text
    Írj egy négysoros verset az erdőről. Eszközt ne használj.
    ```
    **Elvárt:** a teszt-A zöld ✓.
57. **Teendő:** nyisd meg a listát, jelöld ki a teszt-A-t, és nyomd meg a Backspace-t. **Elvárt:** a ✓ eltűnik, a sor ○ („Tétlen”), és a tétlen sorok közé kerül; a tray zöldje megy, ha más nem látott végzés nincs.
58. **Teendő:** ugyanezen a soron nyomd meg a Delete-et. **Elvárt:** a teszt-A a lista aljára, egy csukott csoportba kerül: „▸ Kizárt (1)”. A kijelölés a következő sorra lép (ha a teszt-A volt az utolsó, a fölötte lévőre).
59. **Teendő:** a nyilakkal jelöld ki a „Kizárt (1)” fejlécet, nyomd meg a →-t, lépj le a teszt-A sorára, nyomd meg a ←-t, aztán még egyszer a ←-t. Végül Enter a fejlécen, és még egy Enter. **Elvárt:** a → kinyitja („▾”), a sor halványan látszik; a ← a sorról a fejlécre visz, a nyitott fejlécen bezárja. Az Enter a fejlécen nyit és zár.
60. **Teendő:** `/`, írd be: `teszt-A`. **Elvárt:** a teszt-A halványan, „kizárt” címkével, a nem kizárt találatok után; a csoport fejléce közben nem látszik. Esc, Esc.
61. **Teendő (tétlenül kizárt, futásra visszajön):** a teszt-A-ban küldd el, és állj félre:
    ```text
    Írj egy kb. 300 szavas novellát egy kertről. Eszközt ne használj.
    ```
    Nyisd meg a listát, amíg dolgozik, aztán, amikor végzett, jelöld ki és Enter. **Elvárt:** a teszt-A visszakerül a listába ◐-vel és „kizárt, de fut” címkével (tooltip: „Kizártad, de elkezdett futni, ezért visszakerült a listába. Az első Enter után eltűnik ez a jelölés.”). Az Enter (ugrás) után a címke eltűnik.
62. **Teendő (futás közben kizárt):** a teszt-A-ban küldd el a 61. lépés promptját, és állj félre. Amíg ◐, nyisd meg a listát, jelöld ki a teszt-A-t, és Delete. Amikor végzett, küldj neki még egy ilyen promptot, és állj félre. **Elvárt:** a teszt-A a „Kizárt (1)” csoportba kerül, a során „futáskor se jön vissza” címke. A végzése nem színezi zöldre a trayt (ha más nem látott végzés nincs); az új prompt után is a csoportban marad.
63. **Teendő (kizárt, de vár rád):** a teszt-A-ban küldd el, és állj félre:
    ```text
    Futtasd pontosan ezt a parancsot, és semmi mást ne fűzz hozzá: node -e "require('fs').writeFileSync('lt-9.txt', 'x')"
    ```
    Nyisd meg a listát, engedd A-val. Aztán nyisd ki a csoportot, jelöld ki benne a teszt-A-t, és Delete. **Elvárt:** a kérés alatt a teszt-A a lista fő részében áll, narancs ●, „kizárt” és „futáskor se jön vissza” címkével; jön toast, a tray narancs. A döntés után visszamegy a csoportba. A csoportban a Delete azonnal visszahozza a listába, a címkék eltűnnek.

## L. Kizárás egy időpontig

64. **Teendő:** jelöld ki a teszt-B-t, nyomd meg a Shift+Backspace-t, nézd meg a sávot, aztán Esc. **Elvárt:** a sor alatt egy sáv: „1 óra”, „holnap reggel”, „hétfő reggel” gombok (éjfél és 04:00 között elöl egy „ma reggel” is), egy mező „Mikorig? Például: 2 óra, holnap 9, csütörtök reggel” felirattal, benne a kurzor, egy előnézet és „Enter: kizárás · Tab: a gombok · Esc: mégse”. Amíg a sáv nyitva, a betűk a sávba mennek, nem a listába. Az Esc csak a sávot zárja be, a lista nyitva marad, semmi nem változik.
65. **Teendő:** Shift+Delete a teszt-B-n, és írd be sorban (mindegyik után töröld): `xyz`, `csutortok reggel`, `holnap 9`, `fél óra`, és ha már elmúlt 08:00, `ma reggel`. Az `xyz`-nél és a `ma reggel`-nél nyomj Entert is. **Elvárt:** `xyz`: „Nem értem”, az Enter nem tesz semmit. `csutortok reggel`: az előnézet a következő csütörtök 08:00-ja, például „csütörtök 08:00-ig” (a napot „ma”, „holnap”, a nap neve vagy hat napnál messzebb a dátum mondja). `holnap 9`: „holnap 09:00-ig”. `fél óra`: „ma ÓÓ:PP-ig” (most plusz 30 perc). `ma reggel` 08:00 után: „Ez az időpont már elmúlt”, az Enter nem tesz semmit.
66. **Teendő:** írd be: `2 perc`, és Enter. **Elvárt:** a teszt-B a „Kizárt (1)” csoportba kerül; a során a címke „ma ÓÓ:PP-ig” (a kizárás vége), tooltipje „Eddig zártad ki: … Akkor visszakerül a listába, teendő jelöléssel. …”.
67. **Teendő:** ne nyúlj a teszt-B-hez 2 percig, aztán nyisd meg a listát. **Elvárt:** a teszt-B kikerült a csoportból, és sima sor sárga „teendő” címkével; a kérések alatt, minden más fölött áll. Nem jött toast, a tray színe nem változott miatta.
68. **Teendő:** a teszt-A-ban küldd el, és állj félre:
    ```text
    Futtasd pontosan ezt a parancsot, és semmi mást ne fűzz hozzá: node -e "require('fs').writeFileSync('lt-10.txt', 'x')"
    ```
    Nyisd meg a listát, nézd meg a sorrendet, és engedd A-val. Aztán a teszt-B-n Backspace. **Elvárt:** felül a narancs ● teszt-A, közvetlenül alatta a „teendő” címkés teszt-B, alatta a többi. A Backspace leveszi a „teendő” címkét.
69. **Teendő (csak éjfél és 04:00 között):** Shift+Delete egy soron, Tabbal lépj a „holnap reggel” gombra, nézd meg, aztán Esc. **Elvárt:** az első gomb „ma reggel”; a „holnap reggel”-nél az előnézet alatt egy sor: „Már elmúlt éjfél: ez <a nap neve> 08:00. Biztos?” (az Enter ettől még kizárna). Más időben hagyd ki.

## M. Teendő jelölés (T)

70. **Teendő:** jelöld ki a teszt-B-t, várj fél másodpercet, és nyomd meg a T-t háromszor, mindegyik után nézd a sort. **Elvárt:** „teendő”, aztán „teendő 📌”, aztán nincs címke. A jelölés nem mozgatja a sort, és nem változtat a tray színén.
71. **Teendő:** T egyszer („teendő”), aztán a teszt-B-ben küldd el: `köszi`. **Elvárt:** néhány másodpercen belül a címke eltűnik, akár nyitva van a lista, akár nem (az egyszeri jelölést a saját promptod viszi el).
72. **Teendő:** T kétszer („teendő 📌”), aztán Enter (ugrás), és nyisd meg újra a listát. Végül T. **Elvárt:** a tartós jelölés az ugrás után is ott van; a T leveszi.
73. **Teendő:** a keresőmezőben (`/`) nyomd meg a T-t; aztán Esc, Szóköz (betekintés), és T. **Elvárt:** a mezőben a T egy betű; a betekintésben semmit nem tesz.

## N. Esc felengedéskor

74. **Teendő:** a böngészőben indíts egy videót teljes képernyőn (például YouTube, F billentyű). Nyisd meg a listát a gyorsbillentyűvel, és nyomd meg az Esc-et. Aztán újra a lista, és most tartsd lenyomva az Esc-et 1 másodpercig. **Elvárt:** mindkétszer a lista eltűnik az Esc felengedésekor, és a videó teljes képernyőn marad (a böngésző nem kapja meg az Esc-et).

## O. Subagentek

75. **Teendő:** a teszt-A-ban küldd el, és állj félre:
    ```text
    Indíts egy háttérben futó subagentet az Agent eszközzel, amely eszköz használata nélkül ír egy kb. 1500 szavas novellát egy hajóútról, és a végén visszaadja. Te ne várj rá: zárd le a körödet egy rövid mondattal.
    ```
    Nyisd meg többször a listát, amíg a subagent ír. **Elvárt:** a fő agent köre után is a teszt-A sora ◐ („Dolgozik”) marad, amíg a subagent ír (a sor szövegének tooltipje `↳` jellel mutatja a subagentet). Ha közben szürke ○ lesz, írd meg, mikor. A subagent végén a fő agent még egyet lép, aztán ✓.
76. **Teendő (ha kényelmes):** a teszt-A-ban küldd el:
    ```text
    Folytasd ugyanazt a subagentet a SendMessage eszközzel: írjon még két bekezdést, és adja vissza.
    ```
    **Elvárt:** amíg a folytatott subagent dolgozik, a sor ◐. Ha a Claude Code nem tudja folytatni, írd meg; ha folytatja, de a sor szürke, az hiba.

## P. Használati limit és modell

77. **Teendő:** a teszt-A-ban válts modellt (`/model`, egy másik modellre), és küldj egy promptot: `Mondj egy szót.` **Elvárt:** a válasz után a listában kijelölve az állapotsor a forrás után az új modellt mutatja. Utána állítsd vissza a modellt.

A használati limitet nem lehet kérésre előidézni. Felismerés a valóságban: a session sora lila ◷, szövege „Elérte az 5 órás limitet, ÓÓ:PP-kor folytathatod.” (vagy „Elérte a heti limitet, <nap> ÓÓ:PP-kor folytathatod.”), a lejárta után „A limit lejárt, folytathatod.”. A ◷ sorok a zöld ✓ sorok után, a ◐ sorok előtt állnak. Az állapotsor jobb oldalán „5 órás limit ÓÓ:PP-ig” (vagy „heti limit … -ig”), és a lista piros keretet kap, amíg a limit tart. Egy ◷ soron a Shift+Delete sávjában ott a „limit resetig” gomb. Ha ilyet látsz, küldj róla képet és az időpontot.

## Q. Újraindítás

78. **Teendő:** a teszt-A-ban és a teszt-CLI-ben küldd el, és állj félre:
    ```text
    Mondj egy szót.
    ```
    Amikor mindkettő zöld ✓, nyisd meg a listát, jelöld ki a teszt-CLI-t, és nyomj kétszer Szóközt (betekintés be és ki). A teszt-A-n T kétszer („teendő 📌”), a teszt-B-n Delete (ha van rajta ✓, kétszer), hogy kizárva legyen. A trayben kapcsold be az **Értesítés, ha egy session végzett** pontot. Aztán rögtön tray, **Kilépés**, és indítsd el újra a ClaudeSwitchert a Start menüből. **Elvárt:** a naplóban új `[claudeswitcher] start: version …` sor, és nincs `finishes.json not used` sor. A listában a teszt-A zöld ✓ a „teendő 📌” címkével, a teszt-CLI kék ✓, a teszt-B a „Kizárt (1)” csoportban. A tray zöld, a tooltip „ClaudeSwitcher: 1 végzett”. Nem jön „végzett” toast. Az **Állapot**: „újraindítások eddig: 0”, a számlálók elölről. Ha a teszt-A vagy a teszt-CLI ✓ nélkül jön vissza, írd meg: ez a visszaállítás időtűrésének (1 másodperc) mérése.
79. **Teendő:** a teszt-A-n Delete egyszer (a ✓ lekerül, a „teendő 📌” marad). Aztán rögtön **Kilépés**, és indítsd újra az appot. **Elvárt:** a teszt-A ✓ nélkül, „teendő 📌” címkével; a teszt-CLI kék ✓; a tray nem zöld.
80. **Teendő:** **Kilépés**. Amíg az app nem fut, a teszt-CLI-ben küldd el: `Mondj még egy szót.`, és várd meg a választ. Aztán indítsd el az appot. **Elvárt:** a teszt-CLI sora ✓ nélkül, szürke ○. A régi kék ✓-je elveszett, mert azóta dolgozott; új zöld ✓ sem jön, mert a kilépéskor nem dolgozott. A teszt-A továbbra is ✓ nélkül, „teendő 📌”. Ha a teszt-CLI-n mégis ✓ van, írd meg.
81. **Teendő:** a teszt-A-ban küldd el:
    ```text
    Írj egy kb. 600 szavas novellát egy világítótoronyról. Eszközt ne használj.
    ```
    Amíg a teszt-A ír (a listában ◐), tray, **Kilépés**. Várd meg a VS Code-ban, hogy a teszt-A befejezze a választ. Aztán kattints a böngészőre, és onnan indítsd el az appot a Start menüből (a teszt-A tabja ne legyen elöl). **Elvárt:** a teszt-A zöld ✓ („Épp végzett”), a „teendő 📌” címkével; a tray zöld, a tooltip „ClaudeSwitcher: 1 végzett”. Nem jön „végzett” toast, pedig az értesítés be van kapcsolva. A teszt-CLI továbbra is ✓ nélkül. Ha a teszt-A ✓ nélkül jön vissza, vagy kék, írd meg.
82. **Teendő:** a teszt-A-n T (leveszi), a csoportban a teszt-B-n Delete (visszahozza), és a trayben kapcsold vissza ki az **Értesítés, ha egy session végzett** pontot. **Elvárt:** a teszt-A címke nélkül, a teszt-B a listában; egyik sincs kizárva, auto módban vagy jelölve. A szabályok része így indul.

## R. Szabályok és app szabályok

A teszt session ebben a részben a teszt-A.

### R1. Az „Itt mindig” gomb (I)

83. **Teendő:** kérd az agentet: „Futtasd pontosan ezt, és semmi mást ne fűzz hozzá: `git commit --allow-empty -m "app szabaly 1"`”. **Elvárt:** Claude Code kérdez (a géped ask szabálya miatt), az overlayben ott a kérés.
84. **Teendő:** nyisd meg az overlayt, válaszd ki a kérést, és vidd az egeret az I gomb fölé. **Elvárt:** a „Engedélyezés szabállyal” dobozban `S` Session, `P` Projekt, `G` Gép, `I` Itt mindig, a doboz „Engedélyezés szabállyal” címe középen a gombok fölött, a sor jobb szélén egy halvány, szürke „Szabályok…” felirat, amely csak az egér alatt lesz kék és aláhúzott. A tooltip: „Itt mindig (app): ebben a projektben (P:\08_Apps\cs-spike) az app engedélyezi, Claude Code szabályfájlja nem változik.”
85. **Teendő:** nyomd meg a `?`-t, aztán újra a `?`-t. **Elvárt:** a döntési panel sora `A D S P G I`; a lista csoportjában „Ctrl+,” mellett „beállítások”, „R” mellett „a sor projektjének szabályai”.
86. **Teendő:** várj egy pillanatot, és nyomd meg az I-t. **Elvárt:** megnyílik a szerkesztő Claude Code javaslatával, első sorában a hatókör és a `P:\08_Apps\cs-spike` mappa.
87. **Teendő:** írd át a szabályt sorra az alábbiakra, és mindegyiknél nézd a szerkesztőt. **Elvárt:**
    - `Bash(git * main)`: piros „„Bash(git * main)”: csillag csak a végén lehet.”, a küldés tiltva;
    - `Bash(git commit -m "x" *)`: piros „… idézőjel nem lehet benne.”, a küldés tiltva;
    - `Bash(git *)`: megjelenik a pipálandó „Értem, hogy ez a szabály egy program minden hívását vagy egy domain minden aldomainjét engedi: Bash(git *)”, a küldés addig tiltva, amíg be nem pipálod;
    - `Bash(git push *)`: szürke „Ez a szabály erre a kérésre nem illik, de a kérést most engedélyezem.”, a küldés engedett.
88. **Teendő:** állítsd a szabályt erre: `Bash(git commit *)`, és nyomd meg a Ctrl+Enter-t. **Elvárt:** a parancs lefut a sessionben, a kérés eltűnik a listából. Az `app-rules.json` most így néz ki (más projektek, ha voltak, megmaradnak):
    ```json
    {
      "version": 1,
      "projects": [
        {
          "folder": "P:\\08_Apps\\cs-spike",
          "rules": [
            "Bash(git commit *)"
          ]
        }
      ]
    }
    ```
    A naplóban: `[claudeswitcher] app rules: added Bash rule for P:\08_Apps\cs-spike`.

### R2. Az app szabály dolgozik (L1, L3) és a sor címkéje

89. **Teendő:** kérd: „Futtasd pontosan ezt, semmi mást: `git commit --allow-empty -m "app szabaly 2"`”. **Elvárt (L1):** nincs kérdés, nincs sor az overlayben, a commit létrejön. Az overlayben a session során szürke **szabály 1** címke, nincs `auto` címke; a címke tooltipje „Az app ezzel a szabállyal engedélyezett: Bash(git commit *)”. A naplóban: `app rule: allowed Bash of session … by the Bash rule`, a szabály és a parancs szövege nélkül.
90. **Teendő:** küldj egy új promptot, amely két külön parancsot kér (minden saját prompt nullázza a számlálót, ezért a növekedést egyetlen promptban látod): „Két külön parancsként, egymás után futtasd: először `git commit --allow-empty -m "sima"`, aztán egy kétsoros üzenettel, heredoccal, `git commit -m "$(cat <<'EOF' … EOF )"` alakban (`--allow-empty`).” Ha az agent egy parancsba fűzi a kettőt vagy mást is hozzátesz, kérd újra, hogy külön és csak ezeket. **Elvárt (L3):** mindkettő sor nélkül átmegy, a címke **szabály 2** (a 89. lépés commitja egy korábbi prompté, azt a számláló nem viszi tovább). (Ha mégis megjelenik a kérés, másold ki a parancsot pontosan: az app nyelvtana szűkebb a Claude Code-énál.)
91. **Teendő:** kérd: „Futtasd: `git commit --allow-empty -m "lanc" && git log --oneline -1`”. **Elvárt:** megjelenik a kérés az overlayben (a `git log` részre nincs app szabály, minden résznek illenie kell). Engedd A-val.
92. **Teendő:** egy promptban kérd két külön parancsként: „Futtasd két külön parancsként: `cd /p/08_Apps/cs-spike && git commit --allow-empty -m "cd teszt"`, aztán `git commit --allow-empty -m "cd teszt 2"`.” **Elvárt:** mindkettő sor nélkül átmegy (a projekt saját mappájára mutató `cd` mentes), a címke **szabály 2**. (A 91. lépés kérdéses commitjára kapott A nem számít bele, és az új saját prompt a számlálót nulláról indította.)
93. **Teendő:** küldj egy saját promptot (bármit, például „köszi”). **Elvárt:** néhány másodpercen belül (a beolvasás 3 másodpercenként fut) eltűnik a **szabály** címke, akár nyitva van az overlay, akár nem. Egy újabb prompt után, amely `git commit --allow-empty -m "app szabaly 3"`-t kér, újra **szabály 1**; ez akkor is így van, ha a commit a prompt után pár másodperccel jön, mert a prompt utáni engedélyt a beolvasás nem nullázza.
94. **Teendő:** jelöld ki a sort, nyomd meg röviden a Shift+A-t. **Elvárt:** megjelenik a visszaszámláló, de semmi nem kapcsol ki (a sor nem volt módban). Most tartsd 3 másodpercig: a sor zöld **auto 0** címkét kap, a **szabály 1** megmarad mellette. Egy rövid Shift+A: a mód azonnal kikapcsol (eltűnik az `auto`), a **szabály** címke marad.

### R3. Kézi szerkesztés futás közben

95. **Teendő:** PowerShellben vedd ki a szabályt úgy, ahogy egy átnevezéssel mentő szerkesztő teszi:
    ```powershell
    $f = "$env:APPDATA\@claudeswitcher\desktop\app-rules.json"
    Copy-Item $f "$f.uj"
    notepad "$f.uj"
    Move-Item -Force "$f.uj" $f
    ```
    (a Jegyzettömbben töröld a `"Bash(git commit *)"` sort, mentsd, zárd be, és csak utána futtasd a `Move-Item` sort). **Elvárt:** legfeljebb kb. 2 másodpercen belül a naplóban `app rules: the file changed; 1 project(s) with rules now` (a projekt bejegyzése üres szabálylistával megmarad, ez nem enged semmit). Egy újabb `git commit --allow-empty -m "kezi 1"` most kérdez, és megjelenik az overlayben; engedd A-val.
96. **Teendő:** nyisd meg az `app-rules.json`-t közvetlenül egy szerkesztőben, írd vissza a szabályt (`"rules": ["Bash(git commit *)"]`), mentsd. **Elvárt:** kb. 2 másodpercen belül `app rules: the file changed; 1 project(s) with rules now`, és a következő `git commit --allow-empty -m "kezi 2"` sor nélkül átmegy.
97. **Teendő:** rontsd el a fájlt (töröld az utolsó `}`-t), mentsd. **Elvárt:** a naplóban `app rules: none; the file does not parse (line L, column C), and is not written until fixed` (a fájl szövegéből nincs benne semmi). A következő `git commit --allow-empty -m "kezi 3"` kérdez, és megjelenik a listában. Próbáld I-vel menteni: a panel kiírja „Az app-rules.json nem olvasható, javítsd kézzel. Semmit nem mentettem és nem engedélyeztem.”, és a kérés a listában marad. Engedd A-val.
98. **Teendő:** javítsd vissza a fájlt (tedd vissza a `}`-t), mentsd. **Elvárt:** `app rules: the file changed; 1 project(s) with rules now`, és a következő commit megint sor nélkül megy.
99. **Teendő (egy elem kiesik):** az `app-rules.json`-ban a cs-spike projekt `rules` listájához add hozzá egy idézőjeles szabályt (JSON-ban escape-elve): `"Bash(git commit -m \"x\" *)"`, mentsd, majd kattints a beállítások ablakba, a „Szabályok” fülre. **Elvárt:** a naplóban `[app-rules] dropped the Bash rule of P:\08_Apps\cs-spike: quote` (a szabály szövege nincs benne), az „App” forrásnál a többi szabály látszik, de nincs mellettük **Módosítás** és **Törlés**, a „Hová” listában nincs „App”, a `Legyen app szabály` gomb nincs sehol, és a forrás alatt ez áll: „Az app-rules.json néhány elemét eldobtam (lásd a naplót), ezért az alábbi szabályok csak olvashatók, nem módosítom őket. Javítsd a fájlt kézzel.” Próbáld **Itt mindig**-gel menteni egy kérésnél (kérd újra a 91. lépés láncát, az kérdez): a panel kiírja „Az app-rules.json nem olvasható, javítsd kézzel. Semmit nem mentettem és nem engedélyeztem.”, és semmi nem íródik (a kérést utána engedd A-val). Végül töröld ki az idézőjeles sort, mentsd, kattints vissza az ablakba: a gombok és az űrlap visszajönnek.

### R4. A beállítások és a szabályok az overlayből (L6)

100. **Teendő:** nyisd meg az overlayt, és nyomd meg a Ctrl+,-t (a magyar billentyűzet vesszőjével). **Elvárt (L6):** megnyílik a beállítások ablak a „Beállítások” fülön, elöl van, és az overlay eltűnik. Ha nem nyílik meg, írd meg, és azt is, hogy mit ír ki a gomb.
101. **Teendő:** hozd elő újra az overlayt, és nyomd meg megint a Ctrl+,-t. **Elvárt:** ugyanaz az ablak jön előre, nem nyílik második.
102. **Teendő:** jelöld ki a teszt-A sorát, várj kb. fél másodpercet, nyomd meg az R-t. **Elvárt (L6):** az ablak a „Szabályok” fülre vált, kb. 760 px szélesre nő (a magassága marad), a „Projekt” listában a `cs-spike` van kiválasztva (tooltip: a teljes út). Ha van más projektben futó session is, R annak a során: a fül arra a projektre vált.
103. **Teendő:** az overlayben Ctrl+K, írd be: `r`. **Elvárt:** csak a keresés szövege változik. Ugyanitt Ctrl+,: megnyílnak a beállítások.
104. **Teendő:** egy soron tartsd lenyomva az R-t, aztán próbáld a Shift+R-t és a Ctrl+R-t. **Elvárt:** a nyomva tartott R egyszer nyit; a Shift+R és a Ctrl+R az app szabályok kulcsaként semmit (az app kódja a Ctrl-t és a Shiftet elutasítja). Ha a Ctrl+R mégis újratölti az overlayt, írd meg: az Electron alapértelmezett menüje is gazdája lehet ennek a gyorsítónak. Ezt nem mértük, és a viselkedés régebbi ennél az ágnál.
105. **Teendő:** kérj egy kérdező parancsot (például `git commit --allow-empty -m "link" && git log --oneline -1`), és a panelen kattints a „Szabályok…” linkre. **Elvárt:** a szabályok fül a cs-spike-on nyílik, a kérés várakozik tovább. Utána engedd A-val.

### R5. A szabályok fül

106. **Teendő:** tray, **Beállítások…**, majd a „Szabályok” fül, aztán vissza a „Beállítások” fülre. **Elvárt:** a „Szabályok” fülön az ablak kb. 760 px széles, a „Beállítások” fülön újra kb. 480 px. A „Források” dobozban négy forrás az állapotukkal: „Gép (~/.claude/settings.json)”, „Projekt (.claude/settings.json)”, „Projekt, helyi (.claude/settings.local.json)”, „App”. Ami hiányzik, „Nincs meg.” kezdetű sort kap; a helyi fájlnál az is ott áll, hogy az app nem veszi fel a git kizárásai közé. Alatta „Tiltás (deny)”, „Kérdez (ask)”, „Engedélyezés (allow)”. A géped `Bash(git commit *)` ask szabálya a „Kérdez (ask)” alatt, a „Gép” forrásnál; az app szabály az „Engedélyezés (allow)” alatt, az „App” forrásnál.
107. **Teendő (a tulajdonos esete):** az „Új szabály” űrlapon írd be: `Bash(git commit *)`, Fajta „Engedélyezés (allow)”, Hová „Projekt, helyi (.claude/settings.local.json)”, majd **Felvétel**. **Elvárt:** a szabály megjelenik az „Engedélyezés (allow)” alatt a helyi fájlnál, alatta: „Hiába engedélyezett: a(z) ~/.claude/settings.json ask szabálya (Bash(git commit *)) előbb kérdez. Claude Code a deny, ask, allow sorrendben dönt, a pontosabb szabály nem nyer.” és mellette „Ennek a projektnek már app szabálya.” (mert az R1 részben felvetted). Ha a helyi fájl nem létezett, most létrejött.
108. **Teendő:** az „App” forrásnál töröld a `Bash(git commit *)` app szabályt (**Törlés**). **Elvárt:** eltűnik; a helyi allow alatti megjegyzés mellett most a **Legyen app szabály** gomb áll. Egy `git commit --allow-empty -m "torolve"` most kérdez (engedd A-val).
109. **Teendő:** kattints a **Legyen app szabály** gombra. **Elvárt:** a szabály újra ott van az „App” forrásnál, a gomb helyén „Ennek a projektnek már app szabálya.”, és a következő `git commit --allow-empty -m "visszatett"` sor nélkül megy át.
110. **Teendő (L5):** kérd az agentet: „Futtasd: `touch l5.txt`”. Ha kérdez, tagadd meg (D). Ha nem kérdez, válassz egy másik parancsot, amelyre kérdez. Utána vedd fel a szabályok fülön: `Bash(touch l5.txt)`, allow, a helyi fájlba. Kérd ugyanabban a sessionben újra ugyanezt. **Elvárt (L5):** újraindítás nélkül lefut, kérdés és sor nélkül.
111. **Teendő:** a helyi `Bash(touch l5.txt)` sorában **Módosítás**, írd át erre: `Bash(touch l5b.txt)`, **Mentés**. **Elvárt:** a sor ugyanazon a helyen az új szöveggel áll. Aztán **Törlés**: eltűnik.
112. **Teendő („megváltozott közben”):** a helyi `Bash(git commit *)` sorában kattints a **Módosítás**-ra, írd át a szöveget (például `Bash(git commit -m *)`), de még ne ments. Közben nyisd meg a `P:\08_Apps\cs-spike\.claude\settings.local.json`-t egy szerkesztőben, töröld belőle a `Bash(git commit *)` szabályt (a fájl többi része maradjon úgy, ahogy van: kétszóközös tagolás, és ha a lista kiürül, `[]` álljon ott), mentsd. Most nyomd meg itt a **Mentés**-t. **Elvárt:** piros sor: „A fájl megváltozott közben, újratöltöttem. Nézd meg, és próbáld újra.”, a szerkesztőmező eltűnik, és a lista olyan, amilyen most a fájl (a szabály nélkül). (Csak megváltozott szöveggel megy a kérés a fájlig: ha a Mentést az átírt szöveg nélkül nyomod, vagy a **Mégse**-t, nincs piros sor, de a lista akkor is újratölt a fájl mostani tartalmával. Ha a szerkesztőd máshogy tagolja a fájlt, „A fájl kézzel formázott…” sort kapsz, az nem ennek a lépésnek az eredménye.)
113. **Teendő (deny és L2):** vedd fel a helyi fájlba: `Bash(git tag *)` deny-ként és `Bash(git tag -a *)` allow-ként, az „App” forrásba pedig `Bash(git tag *)`-t. **Elvárt:** a helyi `Bash(git tag -a *)` alatt: „Tiltja: Bash(git tag *) (.claude/settings.local.json). Ezt app szabály sem oldja fel.”, gomb nélkül; az app szabály alatt: „Tiltja: Bash(git tag *) (.claude/settings.local.json), az app szabály hiába illik.”
114. **Teendő (L2):** kérd: „Futtasd: `git tag l2-teszt`”. **Elvárt (L2):** a tag nem jön létre (`git tag` nem listázza). Írd meg, mit láttál: megjelent-e kérés az overlayben, és van-e a naplóban `app rule: allowed Bash … by the Bash rule` sor. Mindkét eset rendben van, ha a tag nem jött létre; ez a mérés azt rögzíti, melyik történik.
115. **Teendő (kézzel formázott fájl):** a `settings.local.json`-ban tegyél egy listát egy sorba (például `"deny": ["Bash(git tag *)"]`), mentsd, majd kattints vissza a beállítások ablakba (a fül a fókusznál újratölt). **Elvárt:** a helyi forrás sora „Kézzel formázott, szerkeszd a szerkesztőben.” egy **Megnyitás** gombbal (az alapértelmezett alkalmazásban nyitja meg a fájlt); a helyi szabályoknál nincs **Módosítás** és **Törlés**, a „Hová” listában nincs a helyi fájl. Javítsd vissza kézzel a kétszóközös formára, mentsd, és kattints vissza az ablakba: a gombok visszajönnek.
116. **Teendő:** „Projekt” lista, **Mappa választása…**, válassz egy másik mappát. **Elvárt:** bekerül a listába, betöltődik. Még egyszer, de a párbeszédablakot **Mégse**: semmi nem változik. Válaszd vissza a cs-spike-ot.
117. **Teendő:** hagyd nyitva az ablakot a „Szabályok” fülön, és a trayből válaszd a **Beállítások…** pontot. **Elvárt:** az ablak a „Beállítások” fülre vált, és kb. 480 px-re keskenyedik.

### R6. A session regiszterbeli mappája (L4)

118. **Teendő:** kérd az agentet: „Hozz létre egy `sub` mappát, aztán külön parancsként futtasd: `cd sub`” (ha a `cd sub` kérdez, engedd A-val). Utána egy új promptban: „Most futtasd pontosan ezt, semmi mást: `git commit --allow-empty -m "l4 teszt"`”. Minden saját prompt nullázza a **szabály** számlálót, ezért a commit előtt a során nincs **szabály** címke. **Elvárt (L4):** ha sor nélkül átmegy és megjelenik a **szabály 1** címke, a regiszter `cwd`-je az indító mappa maradt (a kérés `cwd`-je a `sub`, ami a projekten belül van). Ha megjelenik a kérés, a regiszter `cwd`-je valószínűleg átváltott. Mindkét esetben nyomj R-t a soron, és írd meg, melyik mappa van kiválasztva a „Projekt” listában; ha kéznél van, a `%USERPROFILE%\.claude\sessions\<pid>.json` `cwd` mezőjét is.
119. **Teendő:** ha a Claude Code-od ismeri a `/cd` parancsot: `/cd sub` a sessionben, aztán ugyanaz a commit és R. **Elvárt (L4):** ugyanazt rögzítsd, mint az előző lépésben.

### R7. Ahol nincs app szabály (ha kényelmes)

120. **Teendő:** a cs-spike mappában indíts egy `claude -p` futást, amely egy `git commit --allow-empty`-et kér, például a parancsok PowerShell-ablakában:
    ```powershell
    cd P:\08_Apps\cs-spike
    claude -p 'Futtasd pontosan ezt, semmi mást: git commit --allow-empty -m p-teszt'
    ```
    **Elvárt:** a kérés megjelenik az overlayben piros `claude -p` címkével, nincs I gomb, és az app szabály nem engedi át. Tagadd meg D-vel.

## S. A daemon leállása (ha kényelmes, a végén)

Ez a két lépés a daemon külön folyamatát (Electron utility process) és a diagnosztikát nézi. A daemon folyamatát te állítod le; utána az appot újra kell indítani. Előtte ne várjon kérés a listában.

121. **Teendő:** tray, **Állapot**, írd fel a daemon pidjét. A parancsok PowerShell-ablakában (a `<pid>` helyére a számot):
    ```powershell
    Stop-Process -Id <pid>
    ```
    Közben legyen nyitva a lista. **Elvárt:** az állapotsorban kb. egy-két másodpercig „kapcsolat megszakadt, újracsatlakozás…”, aztán a lista újra él, újranyitás nélkül. A naplóban `[claudeswitcher] the daemon host ended unexpectedly with code …; the daemon is down`, `restarting the daemon host (restart 1 within 60 s)`, `the daemon host is running again (pid …)`. Az **Állapot**: „Daemon: fut (pid <új szám>), újraindítások eddig: 1”.
122. **Teendő:** egy percen belül még háromszor: **Állapot**, az új pid, `Stop-Process -Id <pid>`. Utána tray, **Kilépés**, és indítsd újra az appot. **Elvárt:** a negyedik leállítás után az állapotsorban „a daemon leállt, indítsd újra az appot”, az **Állapot**ban „Daemon: leállt 3 újraindítás után, indítsd újra az appot”, a naplóban `the daemon host was restarted 3 times within 60 s; it stays down until the app restarts`. Az újraindítás után minden a szokásos.

## T. Háttérfeladatok

A teszt session ebben a részben a teszt-A. A háttérparancs kétmásodpercenként kiír egy sort. A parancsokat a külön PowerShell-ablakban futtasd (lásd az 5. lépést).

123. **Teendő:** a teszt-A-ban küldd el, és állj félre:
    ```text
    Indítsd el a háttérben (run_in_background), és ne várj rá, pontosan ezt a parancsot: node -e "setInterval(() => console.log('tick ' + Date.now()), 2000)". Utána zárd le a körödet egy rövid mondattal.
    ```
    **Elvárt:** a kör végén a teszt-A zöld ✓, a neve után szürke „még fut: 1” címke; a tooltipje „1 háttérfeladat fut még. Részletek: →”. A tray zöld, mint eddig, és a tooltipje („ClaudeSwitcher: 1 végzett”) nem említi a háttérfeladatot.
124. **Teendő:** jelöld ki a teszt-A-t, és nyomd meg a → billentyűt. Nézd 10 másodpercig, aztán ←. **Elvárt:** a lista helyén „teszt-A háttérfeladatai”; egy sor: „Bash”, a parancs, „fut: …” növekvő idővel. Alatta a teljes parancs, és a kimenet utolsó sorai („tick …”), másodpercenként frissülve, legalul a legújabb. Az állapotsorban „Vissza: ← vagy Esc · Feladat: ↑ ↓ · Ugrás: Enter · Leállítás: Delete”. A ← után a lista, a teszt-A kijelölve, és a ✓ zöld maradt (a nézet nem számítja látottnak a végzést).
125. **Teendő:** a teszt-A-n Szóköz (betekintés), aztán →, aztán ←, aztán Esc. **Elvárt:** a betekintés alján egy sáv: „Háttérben fut: 1 · Részletek: →”. A → a háttérfeladatokat mutatja, a ← visszavisz a betekintésbe, az Esc a listába. A lista nyitva marad. (A betekintés a ✓-t látottnak számítja, ezért a ✓ most kék.)
126. **Teendő:** a teszt-A-ban küldd el, és állj félre:
    ```text
    Indítsd el a háttérben, és ne várj rá, pontosan ezt: node -e "setTimeout(() => console.log('kész'), 60000)". Utána zárd le a körödet egy rövid mondattal.
    ```
    Amikor a teszt-A végzett, nyisd meg a listát, →, és lépj a ↓ és ↑ billentyűvel a két feladat között. Várd ki a percet a nézetben. **Elvárt:** „még fut: 2”; a nézetben két sor, a régebbi (a „tick”) felül. A perc végén a második sor „véget ért” jelet kap, a kimenete „kész”. (Ha a második feladatot a vége előtt egyszer sem jelölted ki, a kimenete helyén „A feladat véget ért, mielőtt a kimenetét megnyitottad volna.” áll.) A teszt-A ekkor magától új kört kezd (◐), mert a Claude Code értesíti; a köre végén újra zöld ✓, „még fut: 1”.
127. **Teendő (mérés):** a nézetben válaszd a „tick” feladatot, Delete, olvasd el a sávot, Enter. Utána várj egy percet, és nézd a teszt-A-t. A parancsok PowerShell-ablakában:
    ```powershell
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object CommandLine -like '*tick*' | Select-Object ProcessId
    ```
    **Elvárt:** a sáv „Leállítod ezt a feladatot? A Claude Code értesítést kaphat róla, és a session folytathatja. Enter: leállítás, Esc: mégse”, az Enter után „Leállítva.”. A parancs nem ír ki semmit. A naplóban egy `[tasks] stopped task … of session …: root pid … created …, … processes, command node` sor (a parancsnak csak az első szava). Írd meg: kapott-e a teszt-A értesítést (új kör, ◐), mit írt, újraindította-e a parancsot magától, és mikor tűnt el a „háttér” címke. Egy korábbi mérés szerint a Claude Code „failed” értesítést ír (exit code 127), a session egy kört dolgozik, és nem indítja újra a parancsot.
128. **Teendő (mérés):** indítsd újra a „tick” parancsot a 123. lépés promptjával. A teszt-CLI-ben is indítsd el ugyanígy, és ott állítsd le a Claude Code saját felületén (ha van rá parancs, például `/tasks`; ha nincs, hagyd ki). Aztán a teszt-A-ban küldd el: „Állítsd le a háttérfeladatot a TaskStop eszközzel.” **Elvárt:** a teszt-A címkéje a TaskStop után eltűnik. Írd meg, hogy a teszt-CLI címkéje eltűnt-e a Claude Code felületén történt leállítás után (a terv szerint nem tűnik el, amíg a session fut, mert a Claude Code ilyenkor nem ír semmit a naplóba).
129. **Teendő (mérés):** a teszt-B-ben indítsd el a „tick” parancsot a 123. lépés promptjával, aztán zárd be a teszt-B tabját. Futtasd a 127. lépés PowerShell parancsát. Nyisd meg újra a teszt-B-t (a Claude Code korábbi sessionjei közül). **Elvárt:** a parancs nem ír ki semmit (a Claude Code a session végén leállította a feladatot). Az újranyitott teszt-B során nincs „háttér” címke. Ha a parancs kiír egy folyamatot, írd meg, és állítsd le: `Stop-Process -Id <a szám>`.
130. **Teendő (mérés):** a teszt-A-ban küldd el, és állj félre:
    ```text
    Indítsd el a háttérben (run_in_background), és ne várj rá, pontosan ezt a heredoc-os parancsot (három sor, az utolsó az EOF), és zárd le a körödet egy rövid mondattal:
    node - tick-hd <<'EOF'
    setInterval(() => console.log('hd ' + Date.now()), 2000)
    EOF
    ```
    Amikor a teszt-A végzett, nyisd meg a listát, →, jelöld ki ezt a feladatot, Delete, Enter. **Elvárt:** a „Bash” sor és a kimenete („hd …”) látszik, a sávban „Nem találom a folyamatát, ezért nem állítom le.”, és a feladat fut tovább (egy mérés szerint a Claude Code a heredoc-os parancsot `< /dev/null` nélkül csomagolja, ezért az app nem találja meg). A naplóban `[tasks] did not stop task … of session …: not-found`. Ha az app leállította („Leállítva.”), írd meg: ez eltér a mérttől, de nem veszélyes.
131. **Teendő (mérés):** a teszt-A-ban küldd el, és állj félre:
    ```text
    Futtasd előtérben (run_in_background nélkül), a Bash eszköz timeout paraméterét 10000-re állítva, pontosan ezt a parancsot: node -e "setInterval(() => console.log('tick-mv ' + Date.now()), 2000)". Ha a Claude Code a háttérbe teszi, ne várj rá, és zárd le a körödet egy rövid mondattal.
    ```
    Amikor a teszt-A végzett, nyisd meg a listát, →, jelöld ki ezt a feladatot, és nyomj Delete-et. **Elvárt:** a „Bash” sor és a kimenete („tick-mv …”) látszik; a „fut: …” idő a háttérbe tételtől számol, nem a parancs indításától. Az állapotsorban nincs „Leállítás: Delete”, és a Delete nem csinál semmit: a Claude Code által a háttérbe tett parancs folyamata jóval a feladat kezdete előtt indult, ezért az app nem tudja azonosítani, és fel sem kínálja a leállítást. Írd meg, hány másodperc után tette a Claude Code a háttérbe, és mit írt róla. Ha nem tette a háttérbe, hanem leállította, írd meg, és a lépés többi részét hagyd ki.
132. **Teendő:** a teszt-A-n nyomj Delete-et (a ✓ lekerül), ha még fut háttérfeladata; ha nem, indíts egyet a 123. lépés promptjával, és utána Delete. **Elvárt:** a sor szürke ○, a „háttér” címke marad. A → továbbra is megnyitja a nézetet. A végén kérd a teszt-A-t, hogy állítsa le a háttérfeladatait a TaskStop eszközzel.

## U. A nyugodt lista

133. **Teendő (tétlenül felugrik):** legyen a teszt-A-n egy ✓ (a 13. lépés promptjával). A teszt-B-ben küldd el, és állj félre:
    ```text
    Futtasd előtérben: node -e "setTimeout(() => {}, 15000)". Utána futtasd pontosan ezt a parancsot, és semmi mást ne fűzz hozzá: node -e "require('fs').writeFileSync('lt-10.txt', 'x')"
    ```
    Az első parancsot engedélyezd. Nyisd meg a listát, jelöld ki a teszt-A-t, és ne nyúlj se az egérhez, se a billentyűzethez, amíg a második kérés meg nem jön. **Elvárt:** a kijelölés magától a teszt-B-re lép, és egy A elég az engedélyezéshez.
134. **Teendő (közben nem ugrik):** küldd el még egyszer a 133. lépés promptját, és engedélyezd az első parancsot. A listában jelöld ki a teszt-A-t, és amíg a második kérés megjön, lépkedj másodpercenként a ↑ és a ↓ gombbal úgy, hogy a teszt-A-n állj meg. **Elvárt:** a kérés megjelenik a listában, de a kijelölés nem ugrik el; kb. 3 másodperccel az utolsó billentyű után lép a teszt-B-re. Ha közvetlenül az ugrás után (1 másodpercen belül) nyomsz Entert, a teszt-A nyílik meg, nem a teszt-B. A végén döntsd el a kérést.
135. **Teendő (internet nélkül):** kapcsold ki az internetet, a teszt-B-ben küldd el: `Mondj egy szót.`, és állj félre, amíg a Claude Code fel nem adja (ez percekig is tarthat). Nyisd meg a listát, aztán kapcsold vissza az internetet. **Elvárt:** a teszt-B sora piros ⚠ („Hiba miatt leállt”) a hiba szövegével, nem zöld ✓; a tray citromsárga, nem zöld. Enter után a ⚠ szürke. A következő sikeres válasz után a jel eltűnik.
136. **Teendő (némítás):** jelöld ki a teszt-A-t, várj fél másodpercet, és nyomj N-t. Aztán küldd el benne a 13. lépés promptját, és állj félre. **Elvárt:** a sor halványan a lista aljára kerül, „némítva” címkével. Amíg dolgozik, ◐, amikor végzett, ✓, de végig alul marad; a tray nem lesz tőle kék vagy zöld, és a lista nyitáskor nem ezt jelöli ki.
137. **Teendő (néma, de vár rád):** a teszt-A-ban küldd el, és állj félre:
    ```text
    Futtasd pontosan ezt a parancsot, és semmi mást ne fűzz hozzá: node -e "require('fs').writeFileSync('lt-11.txt', 'x')"
    ```
    **Elvárt:** a kérés alatt a teszt-A feljön narancs ●-tel, a tray narancs, és jön toast. A döntés után visszamegy az aljára. Végül N a során: a „némítva” címke eltűnik.
138. **Teendő (az Irányító, a napi munkában):** egy sessiont, amely más sessionöknek ad feladatot, zárj ki Delete-tel, amíg ◌ (a többiekre vár). **Elvárt:** a „Kizárt” csoportban marad akkor is, amikor üzenetet kap és továbbad; csak akkor jön fel, ha rád vár.
139. **Teendő (olvasatlan válasz):** a teszt-A-ban küldd el: `Írj három mondatot a macskákról.`, és állj félre, amíg végez; ne nyisd meg. A teszt-B-ben küldd el, és ott állj félre:
    ```text
    Küldj a SendMessage eszközzel a teszt-A nevű sessionnek pontosan egy üzenetet: „Futtasd előtérben: node -e "setTimeout(() => {}, 60000)", aztán írj egy szót.” Utána zárd le a körödet.
    ```
    Ha a teszt-A engedélyt kér, engedélyezd. Amíg a teszt-A dolgozik, nyisd meg a listát. **Elvárt:** a teszt-A jele ◐, a neve után zöld „✓ válasz” címke, a sora a zöld ✓-k között van, a tray zöld. Szóközre a macskás válasz látszik felül, zöld kiemeléssel („Ezt neked válaszolta, még nem olvastad:”), alatta a teszt-B üzenete. Esc után a címke eltűnt.
140. **Teendő (olvasatlan válasz, újraindítás és Delete):** ismételd meg a 139. lépést a Szóköz nélkül, és amíg a teszt-A dolgozik, lépj ki az appból a tray **Kilépés** pontjával, majd indítsd el. Nyisd meg a listát, jelöld ki a teszt-A-t, és nyomj Delete-et. **Elvárt:** az újraindítás után a „✓ válasz” címke megvan; a Delete leveszi, a sor a listában marad.

## V. Egy MCP szerver linkje és űrlapja

A telepített app frissítése után egyszer telepítsd újra a hookokat a beállítások ablakában (új hook: `Elicitation`), és indíts új sessiont.

141. **Teendő (megnyitás, majd Kész, a napi munkában):** amikor egy MCP szerver jóváhagyó linket kér (például TOTP), nyisd meg a listát. **Elvárt:** a sor és a tray bordó ◉, a panelen a szerver neve, az üzenete és a cím teljes domainje látszik; a VS Code-ban közben nincs kártya. Nyomj A-t: a böngésző megnyílik, az overlay eltűnik. Hagyd jóvá a lapon, és nyisd meg újra a listát: ez a sor van kijelölve, már narancs ●-tel és „megnyitva” címkével, a gomb most **Kész**. A-ra a session továbbmegy.
142. **Teendő (átadás):** a következő ilyen kérésnél A helyett nyomj Entert. **Elvárt:** a session tabja jön fel, és ott van a Claude Code saját kártyája; a listában a sor bordó ◉, de a panel már csak az ugrást kínálja.
143. **Teendő (űrlap):** amikor egy MCP szerver űrlapot kér, nyisd meg a listát. **Elvárt:** a sor bordó ◉, a panelen a szerver üzenete és minden mező látszik, az alapértékekkel; a VS Code-ban közben nincs kártya. Nyomj Tabot, írj az első mezőbe valamit, és nyomj Ctrl+Entert, amíg több mező hibás: semmi nem megy el, és minden hibás mező alatt ott a hiba. Legördülő mezőnél nyisd le a listát Alt+↓-lal, és válassz Enterrel: csak a választás történik meg, a mező nem lép tovább. Nyomj Esc-et kétszer, és nyisd meg újra a listát: ez a sor van kijelölve, a szöveg megvan. Töltsd ki, és az utolsó mezőn nyomj Entert: a session a beírt értékekkel megy tovább.
144. **Teendő (űrlap a listáról):** a következő űrlapnál írj be valamit, nyomj Esc-et, majd Entert. **Elvárt:** nem ugrik, a fókusz visszakerül az első mezőbe, a szöveg megvan. Nyomj megint Esc-et, majd kattints az ugrás gombra. **Elvárt:** a session tabja jön fel a Claude Code saját, üres űrlapjával.
145. **Teendő (amit csak a session engedélyezhet):** küldess egy levelet a saját teszt címedre a mail-local szerverrel, és az appban nyomj A-t. **Elvárt:** a sor kb. 10 másodpercen belül citromsárga ◆, a tray ikonja is citrom (ha más nem vár), „a döntésed nem ment át” szöveggel, és értesítés jön. Enterre a session jön fel, ott engedélyezd: a sor ezután dolgozik. Küldess még egyet: az app már csak a **Tiltás** és az ugrás gombot kínálja.

## Takarítás

146. **Teendő:** a szabályok fülön töröld a tesztszabályokat (helyi `Bash(git commit *)`, `Bash(git tag *)` deny, `Bash(git tag -a *)` allow, az app `Bash(git tag *)`), vagy állítsd vissza az 5. lépésben mentett fájlokat. Az app `Bash(git commit *)`-t hagyd meg, ha kell. **Elvárt:** az `app-rules.json` és a `settings.local.json` olyan, amilyennek hagyni akarod.
147. **Teendő:** töröld a `sub` mappát, az `l5.txt`-t, a teszt fájljait és a `.bak` másolatokat, amelyekre nincs szükséged, és ha a 6. lépésben te hoztad létre, a `.git` mappát is:
    ```powershell
    cd P:\08_Apps\cs-spike
    Remove-Item lt-*.txt, l5.txt -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force sub, .git -ErrorAction SilentlyContinue
    ```
    **Elvárt:** a cs-spike olyan, mint előtte.
148. **Teendő:** nézd meg, nem maradt-e háttérparancs. A parancsok PowerShell-ablakában:
    ```powershell
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object CommandLine -like '*tick*' | Select-Object ProcessId
    ```
    **Elvárt:** a parancs nem ír ki semmit. Ha kiír egy folyamatot, állítsd le: `Stop-Process -Id <a szám>`.
149. **Teendő:** töröld az `fr.yml`-t a nyelvi mappából (`%APPDATA%\@claudeswitcher\desktop\languages`; az `example.yml` maradhat, az app úgyis újraírja). **Elvárt:** a beállítások ablakának **Nyelv** listájában nincs **Próba**.
150. **Teendő:** állítsd vissza a 4. lépésben feljegyzett értékeket: a tray kapcsolóit, a **Nyelv**et, és a **Keret kijelzése terminálos sessionökből** pipát (ha előtte nem volt bent, vedd ki: „A keret kijelzése kikapcsolva.”). **Elvárt:** minden olyan, mint a teszt előtt.
151. **Teendő:** zárd be a teszt sessionjeit (a teszt-A és a teszt-B tabját, és ha még fut, a teszt-CLI-t). **Elvárt:** a soraik eltűnnek a listából, a címkéikkel együtt: amint a `SessionEnd` megjön (a daemon ekkor törli a sessiont), vagy legfeljebb egy beolvasáson belül (kb. 3 másodperc, `POLL_INTERVAL_MS`). (A 30 másodperces határ az app memóriabeli számlálóját ejti el, azt semmi nem mutatja.)

## Visszajelzés

Ha egy lépés eltér, írd meg:

- a lépés számát (például „65.”);
- mit láttál, szó szerint, ahol szöveg (kép is jó);
- a napló idevágó sorát vagy sorait, az időponttal.

A napló a tray **Napló megnyitása** pontjával nyílik; a fájl `%APPDATA%\@claudeswitcher\desktop\logs\claudeswitcher.log`, 1 MiB fölött a régebbi része a `claudeswitcher.old.log`-ba kerül. Ahol egy lépés mérést kér (L1 és L6 között, a 20., 22., 46., 55. és 76. lépés, valamint a 127., 128., 129., 130. és 131. lépés), az eredményt akkor is írd meg, ha minden rendben volt.

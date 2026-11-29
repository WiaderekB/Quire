# Audyt UX Quire

Audyt objął otwieranie i tworzenie projektów, nawigację po plikach, wyszukiwanie, pracę z kartami, kompilację, eksport PDF oraz ustawienia. Poniżej są problemy wykryte w tych ścieżkach i wprowadzone poprawki.

| Obszar | Problem | Zmiana |
| --- | --- | --- |
| Start i powrót do pracy | Projekty ostatnio używane były schowane w menu. Akcja połączenia z Overleaf zajmowała miejsce w lokalnym projekcie. | Ekran startowy pokazuje ostatnie projekty, gdy są dostępne. Połączenie jest dostępne w menu projektu i Quick Open. Przycisk synchronizacji pojawia się w połączonym projekcie. |
| Pliki i konspekt | Długie drzewo plików spychało konspekt. Utworzenie folderu wymagało menu. | Pliki, konspekt i wyszukiwanie przełącza się w nagłówku panelu bocznego. W widoku plików są też akcje tworzenia pliku i folderu. Strzałki sterują drzewem, a F2 otwiera zmianę nazwy. |
| Karty i polecenia | Przy wielu kartach część nazw znikała poza paskiem. Quick Open pokazywał polecenia wymagające otwartego projektu już na ekranie startowym. | Lista otwartych kart pokazuje pełne ścieżki. Obsługuje strzałki, Home, End i Escape. Quick Open uwzględnia stan projektu i edytora. |
| Wyszukiwanie | Po zmianie zapytania dało się jeszcze kliknąć wynik poprzedniego wyszukiwania. Zamknięcie wyszukiwania zawsze wracało do listy plików. | Wyniki aktualizują się dla nowego zapytania, a pasek pokazuje postęp albo brak trafień. Zamknięcie wraca do poprzedniego widoku bocznego. |
| Kompilacja | Trudno było rozpoznać dokument główny i rozpocząć pracę w pustym folderze. | Plik używany do kompilacji ma etykietę **Main**. Można go zmienić z menu pliku. Pusty podgląd prowadzi do utworzenia pliku lub wyboru dokumentu głównego. Status nieaktualnego PDF uruchamia ponowną kompilację. |
| Wąskie okno i tryb skupienia | Przy wąskim podglądzie strzałki stron znikały. | Paski narzędzi mogą przejść do dwóch wierszy. Ustawienia są dostępne z głównego paska narzędzi także w trybie skupienia. Pasek stanu ma 22 px. |

## Wygląd

Grafitowe powierzchnie, zwarte nagłówki paneli i niebieski akcent nawiązują do załączonych referencji. Kolor pomaga rozpoznać typ pliku, zaznaczenie i wynik operacji. Ikony interfejsu oraz znak aplikacji korzystają z Phosphor Icons. Kodowanie kolorystyczne typów plików uzupełnia ich nazwy i rozszerzenia. [Phosphor Icons](https://phosphoricons.com/)

Oddzielenie widoków bocznych i skróty drzewa plików czerpią z nawigacji edytorów kodu. [Interfejs VS Code](https://code.visualstudio.com/docs/editing/getting-started/userinterface) · [Panel projektu Zed](https://zed.dev/docs/project-panel)

## Sprawdzenie

W macOS sprawdzono oba motywy oraz układ przy szerokości 820 px, także przy skrajnych pozycjach separatora. Scenariusze objęły drzewo plików obsługiwane klawiaturą, przejście z wyniku wyszukiwania do źródła, wybór karty i pliku głównego, formatowanie, kompilację i eksport dwustronicowego PDF, projekt z szablonu oraz utworzenie źródła w pustym folderze. Przeszło 13 testów repozytorium.

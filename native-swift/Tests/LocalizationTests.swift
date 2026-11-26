import XCTest
@testable import CaloricSwift

/// Argentine Spanish: registration, locale resolution, completeness of the compiled tables and
/// locale-aware formatting. `scripts/check-localization.py` covers new source strings at build time.
final class LocalizationTests: XCTestCase {
    private static let missing = "\u{0}missing"
    private let catalogs = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()

    private func lproj(_ language: String, in bundle: Bundle = .main) throws -> Bundle {
        let path = try XCTUnwrap(bundle.path(forResource: language, ofType: "lproj"), "\(language).lproj missing from \(bundle.bundleURL.lastPathComponent)")
        return try XCTUnwrap(Bundle(path: path))
    }

    private var widget: Bundle {
        get throws {
            let url = try XCTUnwrap(Bundle.main.builtInPlugInsURL?.appendingPathComponent("CaloricWidget.appex"))
            return try XCTUnwrap(Bundle(url: url))
        }
    }

    /// Keys of a source catalog that need a translation.
    private func translatableKeys(_ catalog: String) throws -> [String] {
        let data = try Data(contentsOf: catalogs.appendingPathComponent(catalog))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let strings = try XCTUnwrap(json["strings"] as? [String: [String: Any]])
        return strings.filter { $0.value["shouldTranslate"] as? Bool != false }.map(\.key).sorted()
    }

    func testSpanishLocalizationsAreRegistered() throws {
        for bundle in [Bundle.main, try widget] {
            XCTAssertEqual(bundle.developmentLocalization, "en")
            XCTAssertTrue(bundle.localizations.contains("es-AR"), "\(bundle.bundleURL.lastPathComponent): \(bundle.localizations)")
            XCTAssertTrue(bundle.localizations.contains("es"), "\(bundle.bundleURL.lastPathComponent): \(bundle.localizations)")
        }
    }

    /// Español (Argentina) picks es-AR; every other Spanish preference lands on the `es` fallback
    /// (which carries the same strings), never on English.
    func testSpanishPreferencesNeverResolveToEnglish() throws {
        let available = Bundle.main.localizations
        func resolved(_ preferences: [String]) -> String? { Bundle.preferredLocalizations(from: available, forPreferences: preferences).first }
        XCTAssertEqual(resolved(["es-AR"]), "es-AR")
        XCTAssertEqual(resolved(["es-AR", "en-US"]), "es-AR")
        XCTAssertEqual(resolved(["es_AR"]), "es-AR")
        for preference in ["es-419", "es-MX", "es-ES", "es-US", "es-UY", "es"] {
            XCTAssertEqual(resolved([preference]).map { $0.hasPrefix("es") }, true, "\(preference) resolved to \(resolved([preference]) ?? "nil")")
        }
        XCTAssertEqual(resolved(["en-US"]), "en")
        XCTAssertEqual(resolved(["fr-FR"]), "en", "Unsupported languages fall back to English")
    }

    /// Every translatable key of every catalog resolves in the compiled es-AR and es tables.
    func testCompiledTablesAreComplete() throws {
        let tables: [(catalog: String, table: String, bundle: Bundle)] = [
            ("Resources/Localizable.xcstrings", "Localizable", .main),
            ("Resources/InfoPlist.xcstrings", "InfoPlist", .main),
            ("Widget/Localizable.xcstrings", "Localizable", try widget),
        ]
        for (catalog, table, bundle) in tables {
            let keys = try translatableKeys(catalog)
            XCTAssertFalse(keys.isEmpty, catalog)
            for language in ["es-AR", "es"] {
                let localized = try lproj(language, in: bundle)
                for key in keys {
                    let value = localized.localizedString(forKey: key, value: Self.missing, table: table)
                    XCTAssertNotEqual(value, Self.missing, "\(catalog): \(language) has no \(key.debugDescription)")
                }
            }
        }
    }

    func testArgentineSpanishStrings() throws {
        let spanish = try lproj("es-AR")
        func string(_ key: String) -> String { spanish.localizedString(forKey: key, value: Self.missing, table: nil) }
        XCTAssertEqual(string("Settings"), "Configuración")
        XCTAssertEqual(string("Search foods (example: banana)"), "Buscá comidas (por ejemplo: banana)")
        XCTAssertEqual(string("Have an account? Sign in"), "¿Ya tenés cuenta? Iniciá sesión")
        XCTAssertEqual(string("meal.sentence.dinner"), "la cena")
        XCTAssertEqual(string("macro.letter.fat"), "G")
        XCTAssertEqual(spanish.localizedString(forKey: "NSMicrophoneUsageDescription", value: Self.missing, table: "InfoPlist"),
                       "Caloric usa el micrófono para que puedas registrar comidas con la voz.")
        let argentina = Locale(identifier: "es_AR")
        XCTAssertEqual(String(format: string("%lld ingredients"), locale: argentina, 1), "1 ingrediente")
        XCTAssertEqual(String(format: string("%lld ingredients"), locale: argentina, 3), "3 ingredientes")
        XCTAssertEqual(String(format: string("Logged %@ to %@, %@ kcal."), locale: argentina, "1 porción de avena", "el desayuno", "150"),
                       "Anoté 1 porción de avena en el desayuno, 150 kcal.")
        XCTAssertEqual(try lproj("es").localizedString(forKey: "Settings", value: nil, table: nil), "Configuración", "The es fallback carries the Argentine strings")
        XCTAssertEqual(try lproj("es-AR", in: widget).localizedString(forKey: "Today's Nutrition", value: nil, table: nil), "Nutrición de hoy")
    }

    func testEnglishStaysTheSourceLanguage() throws {
        let english = try lproj("en")
        XCTAssertEqual(String(format: english.localizedString(forKey: "%lld ingredients", value: nil, table: nil), locale: Locale(identifier: "en_US"), 1), "1 ingredient")
        XCTAssertEqual(english.localizedString(forKey: "macro.letter.fat", value: nil, table: nil), "F")
        XCTAssertEqual(english.localizedString(forKey: "entry.quickAdd.name", value: nil, table: nil), "Quick add")
    }

    /// Display strings are localized; the values synced with the backend and the Expo app are not.
    func testSyncedValuesStayEnglish() throws {
        XCTAssertEqual(Meal.allCases.map(\.rawValue), ["breakfast", "lunch", "dinner", "snacks"])
        XCTAssertEqual(QuickAdd.storedName, "Quick add")
        XCTAssertEqual(QuickAdd.storedServing, "Manual entry")
        XCTAssertEqual(QuickCalories.food(250, split: UserSettings()).name, "Quick add")
        let entry = FoodEntry(meal: .lunch, foodName: "Quick add", serving: "Manual entry", portion: 1, createdAt: 0, dateKey: "2026-11-26", sortIndex: 0)
        XCTAssertTrue(entry.isQuickAdd)
        XCTAssertEqual(entry.displayName, String(localized: "entry.quickAdd.name", defaultValue: "Quick add"))
    }

    func testNumbersAndDatesFollowTheLocale() {
        XCTAssertEqual(SiriText.count(1234, locale: Locale(identifier: "es_AR")), "1.234")
        XCTAssertEqual(SiriText.count(1234, locale: Locale(identifier: "en_US")), "1,234")
        let date = LocalDay.date("2026-11-26")
        XCTAssertNotNil(date)
        XCTAssertEqual(date.map { LocalDay.key($0) }, "2026-11-26")
        XCTAssertNil(LocalDay.date("not-a-day"))
        let formatted = date!.formatted(.dateTime.weekday(.wide).month(.wide).day().year().locale(Locale(identifier: "es_AR")))
        XCTAssertTrue(formatted.contains("noviembre"), formatted)
        XCTAssertEqual(QuickAdd.calories("250,6"), 251)
    }

    func testSiriUnderstandsSpanishAmounts() {
        let grams = SiriLog.parseSpoken("30 gramos de avena")
        XCTAssertEqual(grams.amount, 30); XCTAssertEqual(grams.unit, .grams); XCTAssertEqual(grams.name, "avena")
        let glued = SiriLog.parseSpoken("150gr de pollo")
        XCTAssertEqual(glued.amount, 150); XCTAssertEqual(glued.unit, .grams); XCTAssertEqual(glued.name, "pollo")
        let portions = SiriLog.parseSpoken("2 porciones de arroz")
        XCTAssertEqual(portions.amount, 2); XCTAssertEqual(portions.unit, .portions); XCTAssertEqual(portions.name, "arroz")
    }
}

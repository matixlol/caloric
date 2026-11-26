#!/usr/bin/env python3
"""Checks the String Catalogs for complete Argentine Spanish translations.

    python3 scripts/check-localization.py                  # catalogs only
    python3 scripts/check-localization.py --build-dir DIR  # also find source strings missing from the catalogs
    python3 scripts/check-localization.py --build-dir DIR --sync   # add new source strings to the catalogs

DIR is a -derivedDataPath used for a simulator build; its .stringsdata files list every string the
compiler extracted. Every key must be translated for es-AR and es (the generic Spanish fallback carries
the same Argentine strings) unless it is marked "Don't translate", and translations must keep the
English format specifiers.
"""
import argparse, glob, json, os, re, shutil, subprocess, sys, tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LANGUAGES = ['es-AR', 'es']
# catalog -> (target, stringsdata file filter)
CATALOGS = {
    'Resources/Localizable.xcstrings': ('CaloricSwift', lambda name: name != 'ExtractedAppShortcutsMetadata.stringsdata'),
    'Resources/AppShortcuts.xcstrings': ('CaloricSwift', lambda name: name == 'ExtractedAppShortcutsMetadata.stringsdata'),
    'Resources/InfoPlist.xcstrings': (None, None),
    'Widget/Localizable.xcstrings': ('CaloricWidget', lambda name: name != 'ExtractedAppShortcutsMetadata.stringsdata'),
}
SPECIFIER = re.compile(r'%(?:(\d+)\$)?(?:ll|l)?([@dfsu]|lld)|\$\{[A-Za-z]+\}')


def specifiers(text):
    """Format specifiers as a sorted list of (position, type); unnumbered ones count in order."""
    found, index = [], 0
    for match in SPECIFIER.finditer(text.replace('%%', '')):
        if match.group(0).startswith('${'):
            found.append((match.group(0), ''))
            continue
        index += 1
        found.append((int(match.group(1) or index), match.group(2)))
    return sorted(found)


def values(localization):
    """Every string a localization renders: plain, plural / device variations or a phrase set."""
    if 'stringUnit' in localization:
        return [(localization['stringUnit'].get('state'), localization['stringUnit']['value'])]
    if 'stringSet' in localization:
        return [(localization['stringSet'].get('state'), value) for value in localization['stringSet']['values']]
    result = []
    for variation in localization.get('variations', {}).values():
        for case in variation.values():
            result += values(case)
    return result


def check_catalog(path):
    problems = []
    catalog = json.load(open(os.path.join(ROOT, path)))
    for key, entry in sorted(catalog['strings'].items()):
        if entry.get('shouldTranslate') is False:
            continue
        if entry.get('extractionState') == 'stale':
            problems.append(f'{path}: stale key (no longer in source): {key!r}')
            continue
        localizations = entry.get('localizations', {})
        english = values(localizations['en']) if 'en' in localizations else [(None, key)]
        for language in LANGUAGES:
            if language not in localizations:
                problems.append(f'{path}: {language} missing: {key!r}')
                continue
            translated = values(localizations[language])
            if not translated or any(state != 'translated' or not value for state, value in translated):
                problems.append(f'{path}: {language} not translated: {key!r}')
                continue
            if path.endswith('AppShortcuts.xcstrings'):
                # Phrase sets may differ in size; each phrase needs the app name.
                if any('${applicationName}' not in value for _, value in translated):
                    problems.append(f'{path}: {language} phrase without ${{applicationName}}: {key!r}')
                continue
            expected = specifiers(english[-1][1])
            for _, value in translated:
                if specifiers(value) != expected:
                    problems.append(f'{path}: {language} format specifiers differ from English: {key!r} -> {value!r}')
        if json.dumps(localizations.get('es-AR'), sort_keys=True) != json.dumps(localizations.get('es'), sort_keys=True):
            problems.append(f'{path}: es fallback differs from es-AR: {key!r}')
    return problems


def stringsdata(build_dir, target, accept):
    pattern = os.path.join(build_dir, 'Build/Intermediates.noindex/CaloricSwift.build/*/' + target + '.build/Objects-normal/*/*.stringsdata')
    files = {}
    for file in sorted(glob.glob(pattern)):
        name = os.path.basename(file)
        if accept(name):
            files.setdefault(name, file)  # one architecture is enough
    return list(files.values())


def sync(build_dir, write):
    problems = []
    for path, (target, accept) in CATALOGS.items():
        if not target:
            continue
        files = stringsdata(build_dir, target, accept)
        if not files:
            problems.append(f'No .stringsdata found for {target} in {build_dir}; build for the simulator first.')
            continue
        source = os.path.join(ROOT, path)
        with tempfile.TemporaryDirectory() as directory:
            copy = os.path.join(directory, os.path.basename(path))
            shutil.copy(source, copy)
            args = ['xcrun', 'xcstringstool', 'sync', copy]
            for file in files:
                args += ['--stringsdata', file]
            subprocess.run(args, check=True)
            before, after = json.load(open(source))['strings'], json.load(open(copy))['strings']
            added = sorted(set(after) - set(before))
            stale = sorted(key for key, entry in after.items() if entry.get('extractionState') == 'stale' and before.get(key, {}).get('extractionState') != 'stale')
            if write:
                shutil.copy(copy, source)
            problems += [f'{path}: new source string not in catalog: {key!r}' for key in added]
            problems += [f'{path}: catalog key no longer in source: {key!r}' for key in stale]
    return problems


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--build-dir', help='derived data directory of a simulator build')
    parser.add_argument('--sync', action='store_true', help='write new source strings into the catalogs')
    options = parser.parse_args()
    problems = sync(options.build_dir, options.sync) if options.build_dir else []
    if options.sync:
        problems = [problem for problem in problems if 'not in catalog' not in problem]
    for path in CATALOGS:
        problems += check_catalog(path)
    for problem in problems:
        print(problem)
    keys = sum(len(json.load(open(os.path.join(ROOT, path)))['strings']) for path in CATALOGS)
    print(f'{len(problems)} localization problem(s) across {keys} keys.' if problems else f'Localization complete: {keys} keys translated for {", ".join(LANGUAGES)}.')
    sys.exit(1 if problems else 0)


if __name__ == '__main__':
    main()

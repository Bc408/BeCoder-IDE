/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export function localizeLabels(t: (message: string) => string): Record<string, string> {
	return {
		rendering: t('Rendering the statement…'), renderFailed: t('Could not render the statement.'), submit: t('Submit'), submitCode: t('Submit Code'), importCph: t('Send to CPH'),
		continueQuery: t('Continue Querying'), record: t('Submission Details'),
		compilerCatalogue: t('Verified catalogue; checked again after sign-in'),
		tracking: t('Reading the current submission result…'), resultUnavailable: t('No submission result has been read yet.'), language: t('Language'), submissionLanguage: t('Submission language'),
		preparing: t('Preparing submission…'), submitting: t('Submitting code…'), confirming: t('Confirming the official record…'), waitingTests: t('Waiting for test case results…'),
		interactive: t('Interactive problem'), samples: t('Samples'), input: t('Input'), output: t('Output'),
		copy: t('Copy'), copied: t('Copied'), copyFailed: t('Copy failed. Select the text and copy it manually.'), score: t('Score'),
		translatingChinese: t('Translating to Chinese…'), translatingEnglish: t('Translating to English…'), cancelTranslation: t('Cancel translation'),
		retranslate: t('Retranslate'),
		translationWaiting: t('Waiting for the translation service…'), translationReceiving: t('Translating the statement…'), translationValidating: t('Checking the complete translation…'), translationSaving: t('Saving the translation…'),
		translationRetry: t('Some parts failed. Verified parts are kept until you retry, cancel or the task expires.'), retryTranslation: t('Retry failed parts'),
		chooseLanguage: t('Choose a compiler'), languagesLoading: t('Loading compiler options…'), languagesUnavailable: t('Compiler options unavailable'), languagesLoginRequired: t('Sign in to load compiler options'), statementLanguage: t('Statement language'), problem: t('Problem'), verdict: t('Verdict'), resources: t('Time / Memory'),
		'Time Limit': t('Time Limit'), 'Memory Limit': t('Memory Limit'),
		difficulty: t('Problem Difficulty'), tags: t('Problem Tags'),
		testCases: t('Test Cases'), passedTests: t('Passed tests'),
		sampleExplanation: t('Sample explanation'),
		submittedAt: t('Submission Time'), codeLength: t('Code Size'), source: t('Source Code'), viewSource: t('View in BeCoder'),
		officialSource: t('Source from the official record'), sentSource: t('Source sent in this submission; not yet checked against the official record'),
		compileSucceeded: t('Compilation succeeded'), compileFailed: t('Compilation failed'),
		compileUnavailable: t('Compiler output is unavailable for this record.'),
		owner: t('User'), compiler: t('Compilation Details'),
		'verification_mismatch': t('Source mismatch: the record source differs from the submitted source.'),
	};
}

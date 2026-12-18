'use strict';

var cp = require('child_process');
var os = require('os');
var path = require('path');
var iconv = require('iconv-lite');
var chardet = require('chardet');

/**
 * Check if a platform is Windows
 * @param {string} platform - Value of os.platform()
 * @return {boolean} - True for Windows
 */
function isWindows(platform) {
    return !!platform && platform.match(/^win/) !== null;
}

/**
 * Map a Windows codepage number to an iconv-lite encoding name
 * @param {string} id - Numeric codepage, e.g. "936"
 * @return {string} - Encoding name, e.g. "cp936"
 */
function toEncodingName(id) {
    return id === '65001' ? 'utf8' : 'cp' + id;
}

/**
 * Read the Windows OEM (console) codepage as an iconv-lite encoding name
 * @return {string|null} - Codepage name, or null when it cannot be detected
 */
function detectWindowsCodepage() {
    if (!process.env.SystemRoot) {
        return null;
    }
    var system32 = path.join(process.env.SystemRoot, 'System32');
    // Registry first, chcp as a fallback; both print the number as plain digits
    var commands = [
        ['reg.exe', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'OEMCP'], /REG_SZ\s+(\d+)/],
        ['cmd.exe', ['/d', '/c', 'chcp'], /(\d+)\s*$/],
    ];

    for (var [exe, args, pattern] of commands) {
        try {
            var output = cp.execFileSync(path.join(system32, exe), args, {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
                timeout: 2000,
                windowsHide: true,
            });
            var match = pattern.exec(output);
            if (match) {
                return toEncodingName(match[1]);
            }
        } catch (e) {
            // Try the next command
        }
    }

    return null;
}

// ping.exe writes in the console codepage, so read it once
var windowsCodepage = isWindows(os.platform()) ? detectWindowsCodepage() : null;

/**
 * Get the Windows OEM codepage detected at startup
 * @return {string|null} - Codepage name, or null when it cannot be detected
 */
function getWindowsCodepage() {
    return windowsCodepage;
}

/**
 * Convert system ping output to UTF8
 * @param {Buffer} body - Raw output of the system ping
 * @param {string} platform - Value of os.platform()
 * @param {string} codepage - Optional explicit codepage, otherwise the platform one is used
 * @return {string} - UTF8 string
 */
function convertToUTF8(body, platform, codepage) {
    // Only Windows ping.exe writes in the console codepage
    if (!isWindows(platform)) {
        return body.toString('utf8');
    }

    codepage = codepage || windowsCodepage;
    if (codepage && iconv.encodingExists(codepage)) {
        return iconv.decode(body, codepage);
    }

    var detected = chardet.detect(body);
    return detected && iconv.encodingExists(detected) ? iconv.decode(body, detected) : body.toString('utf8');
}

exports.convertToUTF8 = convertToUTF8;
exports.getWindowsCodepage = getWindowsCodepage;
exports.toEncodingName = toEncodingName;

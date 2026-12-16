# OnePass Privacy Policy

**Last updated: December 16, 2026**

## 1. Overview

OnePass is an open-source, offline-first deterministic password generator. It generates reproducible passwords locally using a master password, website identifiers, account identifiers, and password generation parameters.

OnePass is designed to minimize data handling and does not require an online account or a remote password database.

## 2. Information Processed

OnePass may process the following information solely for password generation:

- Master passwords provided by the user.
- Derived cryptographic keys and generated passwords.
- Website identifiers, domains, and URLs obtained from the active browser tab.
- Optional account identifiers, such as usernames or email addresses.
- Profile salts, password generation rules, and other generation parameters.

All password derivation is performed locally on the user's device.

## 3. Local Storage

OnePass uses local browser storage to retain password generation configurations, including profile salts, default password rules, and necessary configuration backups.

OnePass does not persist master passwords, derived cryptographic keys, or generated passwords.

Temporary generation parameters are processed in memory and are not retained as part of the active configuration.

The browser extension uses `chrome.storage.local` and does not use `chrome.storage.sync`.

Users may explicitly export configuration or generation parameter files for backup and portability. These files are managed by the user.

## 4. Browser Permissions

The browser extension requests the following permissions:

- **activeTab:** Temporarily accesses the active tab's URL to determine the website identifier for password generation when the extension is invoked.
- **storage:** Stores and retrieves password generation configurations locally.

OnePass does not monitor browsing history in the background, inspect webpage content, capture website login credentials, or automatically fill website forms.

## 5. Data Transmission and Sharing

The OnePass extension does not transmit user data to the developer or external servers.

OnePass does not use advertising, analytics, telemetry, or tracking services within the extension.

User data is not sold, rented, or shared with third parties.

## 6. Data Retention and Deletion

Password generation configurations remain in local storage until replaced or removed by the user.

Master passwords, derived keys, and generated passwords are handled temporarily during password generation and use.

Users can remove locally stored extension data by uninstalling the extension. Exported configuration files and copied passwords remain under the user's control.

OnePass cannot control operating system clipboard history, clipboard synchronization, browser memory, or files independently retained by the user.

## 7. Chrome Web Store Limited Use Compliance

OnePass's handling of user data complies with the Chrome Web Store User Data Policy, including its Limited Use requirements.

User data is used exclusively to provide and support the extension's disclosed password generation functionality.

## 8. Changes to This Policy

This privacy policy may be updated to reflect changes in OnePass's functionality or applicable privacy requirements.

The latest version will be made available through the official project website or repository.

## 9. Contact

For privacy-related questions or concerns, please contact the developer through the official GitHub repository:

https://github.com/e-cloud/1pass

Please do not include master passwords, generated passwords, private configuration files, or other sensitive information in public issues.

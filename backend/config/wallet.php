<?php

return [
    /*
    | Apple Wallet pass signing (PRD 204). A .pkpass is only accepted
    | by Apple when its manifest is PKCS#7-signed with a Pass Type ID
    | certificate chaining to the WWDR intermediate. Until the owner
    | provisions these (Apple Developer account), the wallet endpoints
    | answer 501 wallet_not_configured instead of serving an unsigned
    | pass Apple would reject. Paths point at PEM files outside the
    | repo; the private key may be passphrase-protected.
    */
    'apple' => [
        'pass_type_identifier' => env('WALLET_APPLE_PASS_TYPE_IDENTIFIER'),
        'team_identifier' => env('WALLET_APPLE_TEAM_IDENTIFIER'),
        'certificate_path' => env('WALLET_APPLE_CERTIFICATE_PATH'),
        'private_key_path' => env('WALLET_APPLE_PRIVATE_KEY_PATH'),
        'private_key_passphrase' => env('WALLET_APPLE_PRIVATE_KEY_PASSPHRASE'),
        'wwdr_certificate_path' => env('WALLET_APPLE_WWDR_CERTIFICATE_PATH'),
        'icon_path' => env('WALLET_APPLE_ICON_PATH'),
    ],
];

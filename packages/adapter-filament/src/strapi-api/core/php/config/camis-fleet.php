<?php

declare(strict_types=1);

/*
 * This deployment's place in a fleet (camis fleet; App\Http\Controllers\FleetHealth). A fleet is
 * every deployed instance of one project, listed in the project's fleet.json; an app in no fleet
 * sets none of these and has no health report.
 *
 *   FLEET_INSTANCE  this deployment's id in fleet.json
 *   FLEET_GROUP     its database group there: the instances that share this database
 *   FLEET_TOKEN     one value across the fleet; as a bearer it unlocks the detailed health report
 */

return [
    'instance' => (string) env('FLEET_INSTANCE', ''),
    'group' => (string) env('FLEET_GROUP', ''),
    'token' => (string) env('FLEET_TOKEN', ''),

    // The secrets a token or a session issued by one instance is checked with on another, so they
    // must be the same on every instance. The report carries a fingerprint of each, never a value.
    'secrets' => [
        'appKey' => (string) env('APP_KEY', ''),
        'jwtSecret' => (string) env('JWT_SECRET', ''),
        'adminJwtSecret' => (string) env('ADMIN_JWT_SECRET', ''),
        'apiTokenSalt' => (string) env('API_TOKEN_SALT', ''),
        'transferTokenSalt' => (string) env('TRANSFER_TOKEN_SALT', ''),
    ],
];

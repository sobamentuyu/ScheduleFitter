<?php
declare(strict_types=1);
require dirname(__DIR__) . '/vendor/autoload.php';

use App\Config\Database;
use App\Controllers\ScheduleSuggestionController;
use App\Http\Request;
use App\Repositories\EventRepository;

$pdo = Database::getConnection();
// Connection-local table and sequence: never touch real events, even when the controller commits.
$pdo->exec('CREATE TEMP TABLE events (
    id BIGSERIAL PRIMARY KEY, user_id INTEGER NOT NULL, title TEXT NOT NULL,
    description TEXT, location TEXT, category TEXT, start_at TIMESTAMPTZ NOT NULL,
    end_at TIMESTAMPTZ NOT NULL, all_day BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now(),
    client_request_id VARCHAR(64), UNIQUE(user_id, client_request_id))');
$repository = new EventRepository($pdo);
$controller = new ScheduleSuggestionController(repository: $repository);
$_SESSION['user'] = ['id' => 1];
function approve(array $payload): array {
    global $controller;
    ob_start();
    $controller->approve(new Request('POST', '/api/schedule-suggestions/approve', [], $payload));
    $body = json_decode(ob_get_clean(), true, flags: JSON_THROW_ON_ERROR);
    return [http_response_code(), $body];
}
function candidate(string $key, string $start, string $end): array {
    return ['client_request_id' => $key, 'title' => 'merge test', 'description' => null,
        'location' => null, 'category' => null, 'start_at' => "2026-12-10T{$start}:00+09:00",
        'end_at' => "2026-12-10T{$end}:00+09:00", 'all_day' => false];
}
try {
    $old = $repository->create(['user_id' => 1] + candidate('old', '10:00', '11:00'));
    $move = $repository->create(['user_id' => 1] + candidate('move', '13:00', '14:00'));
    $payload = ['creates' => [candidate('draft-a', '10:00', '11:00'), candidate('draft-b', '13:00', '14:00')],
        'updates' => [['id' => (int)$move['id'], 'start_at' => '2026-12-10T15:00:00+09:00', 'end_at' => '2026-12-10T16:00:00+09:00', 'all_day' => false]],
        'deletes' => [(int)$old['id']]];
    [$status, $first] = approve($payload);
    assert($status === 201, json_encode($first));
    assert(count($first['created']) === 2);
    assert($repository->findById((int)$old['id'], 1) === null);
    [$status, $retry] = approve($payload);
    assert($status === 200, json_encode($retry));
    assert(array_column($retry['created'], 'id') === array_column($first['created'], 'id'));
    assert($retry['updated_count'] === 0 && $retry['deleted_count'] === 0);
    assert((int)$pdo->query('SELECT count(*) FROM events')->fetchColumn() === 3);

    // Invalid new time must roll back the existing-event deletion too.
    [$status] = approve(['creates' => [candidate('bad', '10:30', '11:30')], 'updates' => [], 'deletes' => [(int)$move['id']]]);
    assert($status === 422);
    assert($repository->findById((int)$move['id'], 1) !== null);
    // A partially registered selection must not replay existing-event changes.
    [$status] = approve(['creates' => [candidate('draft-a', '10:00', '11:00'), candidate('fresh', '18:00', '19:00')], 'updates' => [], 'deletes' => [(int)$move['id']]]);
    assert($status === 422);
    assert($repository->findById((int)$move['id'], 1) !== null);
    $_SESSION['user'] = ['id' => 2];
    [$status, $other] = approve(['creates' => [candidate('draft-a', '10:00', '11:00')], 'updates' => [], 'deletes' => []]);
    assert($status === 201);
    assert($other['created'][0]['id'] !== $first['created'][0]['id']);
} finally {
    $repository->rollBack();
    $pdo->exec('DROP TABLE pg_temp.events');
}
echo "Schedule approval retry/rollback tests passed\n";

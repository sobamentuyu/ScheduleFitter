<?php
declare(strict_types=1);
require dirname(__DIR__) . '/vendor/autoload.php';
use App\Config\Database;
use App\Repositories\EventRepository;

$pdo = Database::getConnection();
$pdo->beginTransaction();
try {
    // Temporary table shadows production events. Nothing is committed.
    $pdo->exec('CREATE TEMP TABLE events (LIKE public.events INCLUDING ALL) ON COMMIT DROP');
    $pdo->exec('ALTER TABLE events ADD COLUMN IF NOT EXISTS client_request_id VARCHAR(64)');
    $pdo->exec('CREATE UNIQUE INDEX test_events_request ON events(user_id, client_request_id)');
    $repository = new EventRepository($pdo);
    $payload = ['user_id' => 1, 'title' => 'retry test', 'start_at' => '2026-10-24T15:00:00+09:00',
        'end_at' => '2026-10-24T16:00:00+09:00', 'client_request_id' => 'retry-test'];
    $first = $repository->create($payload);
    $retry = $repository->create($payload);
    assert($first['id'] === $retry['id']);
    assert((int)$pdo->query('SELECT count(*) FROM events')->fetchColumn() === 1);
    $other = $repository->create(array_replace($payload, ['user_id' => 2]));
    assert($other['id'] !== $first['id']);
    unset($payload['client_request_id']);
    $repository->create($payload);
    $repository->create($payload);
    assert((int)$pdo->query('SELECT count(*) FROM events')->fetchColumn() === 4);
    echo "Event idempotency tests passed\n";
} finally { $pdo->rollBack(); }

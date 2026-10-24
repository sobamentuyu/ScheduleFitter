<?php
declare(strict_types=1);
require dirname(__DIR__) . '/vendor/autoload.php';
use App\Http\ScheduleConversation;

function eventData(): array {
    return ['title' => '会議', 'description' => null, 'location' => null, 'category' => null,
        'start_at' => null, 'end_at' => null, 'all_day' => false, 'missing_fields' => ['date']];
}
function rejects(callable $fn): void {
    try { $fn(); } catch (InvalidArgumentException | UnexpectedValueException $e) { return; }
    throw new RuntimeException('Expected rejection');
}
$one = ['draft_id' => 'draft-1', 'context_notes' => '15時から2時間。日付未定。', 'edit_state' => 'editing'] + eventData();
$two = array_replace($one, ['draft_id' => 'draft-2', 'title' => '歯医者']);
$context = ScheduleConversation::parse(['editing_events' => [$one, $two]]);
assert($context['editing_events'][0]['context_notes'] === $one['context_notes']);
assert(ScheduleConversation::parse(['editing_events' => json_encode([$one])])['editing_events'][0]['draft_id'] === 'draft-1');
rejects(fn() => ScheduleConversation::parse(['editing_events' => [array_replace($one, ['edit_state' => 'completed'])]]));
rejects(fn() => ScheduleConversation::parse(['editing_events' => [$one, $one]]));
rejects(fn() => ScheduleConversation::parse(['editing_events' => array_fill(0, 11, $one)]));
rejects(fn() => ScheduleConversation::parse(['editing_events' => 'bad json']));
rejects(fn() => ScheduleConversation::parse(['editing_events' => str_repeat(' ', 32001)]));
rejects(fn() => ScheduleConversation::parse(['editing_events' => [$one], 'target_draft_id' => 'unknown']));
$update = ['draft_id' => 'draft-1', 'context_notes' => $one['context_notes']] + eventData();
$result = ScheduleConversation::validateResponse(['events' => [$update]], $context);
assert(count($result['events']) === 1); // Unchanged draft-2 must not be repeated.
assert($result['events'][0]['draft_id'] === 'draft-1');
assert($result['events'][0]['status'] === 'needs_clarification');
$ambiguous = ['events' => [], 'clarification' => ['candidate_ids' => ['draft-1', 'draft-2'], 'request' => '15時にして']];
assert(ScheduleConversation::validateResponse($ambiguous, $context)['events'] === []);
rejects(fn() => ScheduleConversation::validateResponse(array_replace($ambiguous, ['events' => [$update]]), $context));
rejects(fn() => ScheduleConversation::validateResponse(['events' => [array_replace($update, ['draft_id' => 'unknown'])]], $context));
$targeted = ScheduleConversation::parse(['editing_events' => [$one, $two], 'target_draft_id' => 'draft-2']);
rejects(fn() => ScheduleConversation::validateResponse(['events' => [$update]], $targeted));
rejects(fn() => ScheduleConversation::validateResponse($ambiguous, $targeted));
$new = ScheduleConversation::validateResponse(['events' => [eventData()]], ScheduleConversation::parse([]));
assert(strlen($new['events'][0]['draft_id']) === 32);
echo "ScheduleConversation tests passed\n";

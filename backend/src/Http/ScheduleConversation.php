<?php
namespace App\Http;

use InvalidArgumentException;
use UnexpectedValueException;

/** Stateless, bounded context. Browser history is never stored on the server. */
final class ScheduleConversation
{
    public const MAX_CONTEXT_BYTES = 32000;

    public static function parse(array $body): array
    {
        try {
            $events = $body['editing_events'] ?? [];
            if (is_string($events)) {
                if (strlen($events) > self::MAX_CONTEXT_BYTES) throw new InvalidArgumentException('編集中の予定データが大きすぎます。');
                $events = json_decode($events, true, 32, JSON_THROW_ON_ERROR);
            }
            if (!is_array($events) || !array_is_list($events) || count($events) > 10) {
                throw new InvalidArgumentException('編集中の予定は最大10件です。');
            }
            if (strlen(json_encode($events, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR)) > self::MAX_CONTEXT_BYTES) {
                throw new InvalidArgumentException('編集中の予定データが大きすぎます。');
            }
            $context = [];
            foreach ($events as $event) {
                if (!is_array($event) || ($event['edit_state'] ?? null) !== 'editing') {
                    throw new InvalidArgumentException('編集中の予定だけを送信してください。');
                }
                $id = $event['draft_id'] ?? null;
                if (!self::validId($id) || isset($context[$id])) throw new InvalidArgumentException('候補IDが不正です。');
                $notes = self::notes($event['context_notes'] ?? '');
                unset($event['draft_id'], $event['edit_state'], $event['context_notes']);
                $validated = ScheduleSuggestionValidator::validate(['events' => [$event]])['events'][0];
                unset($validated['status']);
                $context[$id] = ['draft_id' => $id, 'context_notes' => $notes] + $validated;
            }
            $target = $body['target_draft_id'] ?? null;
            if ($target !== null && (!is_string($target) || !isset($context[$target]))) {
                throw new InvalidArgumentException('修正対象の予定が見つかりません。');
            }
            return ['editing_events' => array_values($context), 'target_draft_id' => $target];
        } catch (\JsonException | UnexpectedValueException | \TypeError $e) {
            throw new InvalidArgumentException('編集中の予定データが不正です。', 0, $e);
        }
    }

    /** The model returns only new/changed candidates, or a clarification, never both. */
    public static function validateResponse(mixed $data, array $context): array
    {
        if (!is_array($data) || !isset($data['events']) || !is_array($data['events'])
            || !array_is_list($data['events']) || count($data['events']) > 50
            || array_diff(array_keys($data), ['events', 'clarification']) !== []) {
            throw new UnexpectedValueException('Invalid conversation response.');
        }
        $known = array_column($context['editing_events'], null, 'draft_id');
        $target = $context['target_draft_id'];
        $clarification = $data['clarification'] ?? null;
        if ($clarification !== null) {
            $ids = $clarification['candidate_ids'] ?? null;
            $request = $clarification['request'] ?? null;
            if ($target !== null || $data['events'] !== [] || !is_array($ids) || !array_is_list($ids)
                || count($ids) < 2 || count($ids) > 10 || !is_string($request)
                || trim($request) === '' || mb_strlen($request) > 4000) {
                throw new UnexpectedValueException('Invalid clarification.');
            }
            foreach ($ids as $id) {
                if (!is_string($id) || !isset($known[$id])) throw new UnexpectedValueException('Unknown clarification candidate.');
            }
            if (count(array_unique($ids)) !== count($ids)) throw new UnexpectedValueException('Duplicate clarification candidate.');
            return ['events' => [], 'clarification' => ['candidate_ids' => $ids, 'request' => $request]];
        }
        $metadata = [];
        $seen = [];
        foreach ($data['events'] as &$event) {
            if (!is_array($event)) throw new UnexpectedValueException('Invalid event.');
            $id = $event['draft_id'] ?? null;
            if ($id !== null && (!is_string($id) || !isset($known[$id]) || isset($seen[$id]))) {
                throw new UnexpectedValueException('Invalid draft reference.');
            }
            if ($target !== null && $id !== $target) throw new UnexpectedValueException('The response changed another draft.');
            if ($id !== null) $seen[$id] = true;
            $notes = self::notes($event['context_notes'] ?? '');
            $metadata[] = ['draft_id' => $id ?? bin2hex(random_bytes(16)), 'context_notes' => $notes];
            unset($event['draft_id'], $event['context_notes']);
        }
        unset($event);
        unset($data['clarification']);
        $result = ScheduleSuggestionValidator::validate($data);
        foreach ($result['events'] as $index => &$event) {
            $event = $metadata[$index] + $event;
            foreach (['title' => 255, 'description' => 2000, 'location' => 500, 'category' => 50] as $key => $limit) {
                if ($event[$key] !== null && mb_strlen($event[$key]) > $limit) throw new UnexpectedValueException('Event text is too long.');
            }
        }
        unset($event);
        $result['clarification'] = null;
        return $result;
    }

    private static function validId(mixed $id): bool
    {
        return is_string($id) && preg_match('/^[a-zA-Z0-9-]{1,64}$/D', $id) === 1;
    }

    private static function notes(mixed $value): string
    {
        if (!is_string($value) || mb_strlen($value) > 1000) throw new UnexpectedValueException('Invalid context notes.');
        return $value;
    }
}

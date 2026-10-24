<?php
namespace App\Controllers;

use App\Http\Request;
use App\Http\Response;
use App\Http\ScheduleSuggestionPayload;
use App\Services\GeminiService;
use App\Repositories\EventRepository;
use InvalidArgumentException;
use App\Http\ScheduleConversation;
use RuntimeException;

final class ScheduleSuggestionController
{
    private const IMAGE_USER_PROMPT = 'この画像から予定情報だけを抽出してください';
    private const IMAGE_AND_TEXT_USER_PROMPT = '次の画像とテキストから予定情報だけを抽出してください。テキストは画像を補う追加情報です。';

    public function __construct(
        private readonly GeminiService $gemini = new GeminiService(),
        private readonly ?EventRepository $repository = null,
    ) {}

    private function requireUserId(): ?int
    {
        $sessionUser = $_SESSION['user'] ?? null;

        if (is_array($sessionUser) && isset($sessionUser['id']) && (int) $sessionUser['id'] >= 1) {
            return (int) $sessionUser['id'];
        }

        Response::error('ログインが必要です', 401);
        return null;
    }

    public function create(Request $request): void
    {
        try {
            $userId = $this->requireUserId();
            if ($userId === null) {
                return;
            }

            $payload = ScheduleSuggestionPayload::parse($request->body, $request->files);
            $context = ScheduleConversation::parse($request->body);
            $input = json_encode(['request' => $payload['request']] + $context, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
            $instructionPath = dirname(__DIR__) . '/Prompts/order.txt';
            $systemInstruction = file_get_contents($instructionPath);

            if ($systemInstruction === false || trim($systemInstruction) === '') {
                throw new RuntimeException('Gemini instruction file could not be loaded.');
            }

            $now = new \DateTimeImmutable('now', new \DateTimeZone('Asia/Tokyo'));

            $systemInstruction .= "\n\nTrusted reference context:\n"
                . 'reference_datetime: ' . $now->format(\DateTimeInterface::ATOM) . "\n"
                . "timezone: Asia/Tokyo\n";

            $generationConfig = [
                'responseMimeType' => 'application/json',
            ];

            if ($payload['kind'] === 'image') {
                $parts = $payload['request'] !== ''
                    ? [
                        ['text' => self::IMAGE_AND_TEXT_USER_PROMPT],
                        ['text' => $input],
                        ['inlineData' => [
                            'mimeType' => $payload['mimeType'],
                            'data' => base64_encode($payload['bytes']),
                        ]],
                    ]
                    : [
                        ['text' => self::IMAGE_USER_PROMPT],
                        ['text' => $input],
                        ['inlineData' => [
                            'mimeType' => $payload['mimeType'],
                            'data' => base64_encode($payload['bytes']),
                        ]],
                    ];

                $rawSuggestion = $this->gemini->generateFromParts(
                    $parts,
                    $systemInstruction,
                    $generationConfig,
                );
            } else {
                $rawSuggestion = $this->gemini->generateText(
                    $input,
                    $systemInstruction,
                    $generationConfig,
                );
            }

            $suggestion = json_decode(
                $rawSuggestion,
                true,
                512,
                JSON_THROW_ON_ERROR
            );
            $suggestion = ScheduleConversation::validateResponse($suggestion, $context);

            $repository = $this->repository;
            foreach ($suggestion['events'] as $index => $event) {
                $suggestion['events'][$index]['conflicts'] = null;
                if ($event['start_at'] === null || $event['end_at'] === null) {
                    continue;
                }

                $repository ??= new EventRepository();
                $conflicts = $repository->findScheduleConflicts(
                    $userId,
                    $event['start_at'],
                    $event['end_at'],
                );

                $suggestion['events'][$index]['conflicts'] = $conflicts;

                if ($conflicts !== []) {
                    $suggestion['events'][$index]['status'] = 'needs_clarification';
                }
            }
            Response::json([
                'suggestion' => $suggestion,
            ]);
        } catch (InvalidArgumentException $exception) {
            Response::error($exception->getMessage(), 422);
        } catch (RuntimeException $exception) {
            Response::error('Unable to generate a schedule suggestion.', 502, [
                'detail' => $exception->getMessage(),
            ]);
        } catch (\JsonException $exception) {
            Response::error('Unable to generate a schedule suggestion.', 502, [
                'detail' => $exception->getMessage(),
            ]);
        }
    }
}

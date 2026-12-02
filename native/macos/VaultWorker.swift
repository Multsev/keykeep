import Foundation

// Retaining the worker keeps the Rust pointer alive for the entire queued operation.
final class VaultWorker {
    struct Result {
        let response: [String: Any]
        let changed: Bool
    }

    private let queue = DispatchQueue(label: "com.max.keykeep.vault", qos: .userInitiated)
    private let pointer: UnsafeMutableRawPointer

    init?(_ file: String, _ state: String) {
        guard let session = kk_new_at(file, state) else { return nil }
        pointer = session
    }

    func withHandle<T>(_ body: (UnsafeMutableRawPointer) -> T) -> T {
        queue.sync { body(pointer) }
    }

    private func perform(_ args: [String: Any]) -> Result {
        let before = kk_index_version(pointer)
        guard let data = try? JSONSerialization.data(withJSONObject: args),
              let request = String(data: data, encoding: .utf8),
              let answer = kk_call(pointer, request) else {
            return Result(response: ["error":"Ошибка операции"], changed: false)
        }
        defer { kk_free_text(answer) }
        let bytes = Data(bytes: answer, count: strlen(answer))
        let response = (try? JSONSerialization.jsonObject(with: bytes) as? [String: Any]) ?? ["error":"Ошибка ответа"]
        return Result(response: response, changed: before != kk_index_version(pointer))
    }

    func call(_ args: [String: Any]) -> Result {
        queue.sync { perform(args) }
    }

    func submit(_ args: [String: Any], _ completion: @escaping (Result) -> Void) {
        queue.async {
            let result = self.perform(args)
            DispatchQueue.main.async { completion(result) }
        }
    }

    deinit { kk_close(pointer) }
}

Run the flop-watcher orchestrator at G:/PROJECT/flopwatcher/scripts/run.mjs
using the documented env (Node >=22.5, BROWSER_USE_API_KEY in ~/.hermes/.env).
Emit the digest to the operator chat if anything was published. Stay silent
otherwise.

Steps:
1. cd G:/PROJECT/flopwatcher
2. node scripts/run.mjs
3. If exit code is 0 and items were published, summarize what was posted
   (count, first seq, room). If no new items, stay silent.
4. If exit code is non-zero, report the error.

The output room is `lobby` (interim). The watcher DID is
did:key:z6Mkt1dE2bNSCEti4oVvjvuWzQAdEAG98t3T9naCQFLHoenj.

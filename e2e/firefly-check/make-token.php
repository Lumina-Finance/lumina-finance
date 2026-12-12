<?php
// Creates the seed user in a fresh Firefly III and prints a personal access token for its API
require '/var/www/html/vendor/autoload.php';
$app = require '/var/www/html/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
$repository = app(FireflyIII\Repositories\User\UserRepositoryInterface::class);
$user = FireflyIII\User::where('email', 'seed@example.com')->first()
    ?? $repository->store(['email' => 'seed@example.com', 'password' => bin2hex(random_bytes(16))]);
$repository->attachRole($user, 'owner');

// Firefly III's web sign-up gives each new user a group they own, and its database correction
// fails on a user without one from 6.7.15. No Firefly III command creates the group in every
// release the check supports, so this does what the sign-up does
if (null === $user->user_group_id) {
    $group = FireflyIII\Models\UserGroup::create(['title' => $user->email]);
    $owner = FireflyIII\Models\UserRole::whereTitle(FireflyIII\Enums\UserRoleEnum::OWNER->value)->firstOrFail();
    FireflyIII\Models\GroupMembership::create(['user_id' => $user->id, 'user_group_id' => $group->id, 'user_role_id' => $owner->id]);
    $user->user_group_id = $group->id;
    $user->save();
}

echo $user->createToken('seed')->accessToken, PHP_EOL;

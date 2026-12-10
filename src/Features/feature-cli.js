#!/usr/bin/env node
import { Command } from 'commander';
import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import { execa } from 'execa';
import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js';
import { PerforceService } from '#SRC/Shared/PerforceService.js';
import { FeatureRetirement } from '#SRC/Features/FeatureRetirement.js';
import { FeatureTasks } from '#SRC/Features/FeatureTasks.js';
import { featureStorage, withFeatureLock } from '#SRC/Features/FeatureRegistry.js';

/** @import { RetirementOptions } from '#SRC/Features/FeatureRetirement.js' */
/** @import { FeatureWorkspaceSetup } from '#SRC/Features/FeatureWorkspaceService.js' */

/** @description Command-line parser shared by feature operations. */
const program = new Command();

/**
 * @description Creates the shared workspace service with progress on stderr and JSON results on stdout.
 * @returns {FeatureWorkspaceService} Configured service.
 */
function createFeatureWorkspaceService()
{
    const featureStorageDirectory = program.opts().storage;
    const workspaceService = new FeatureWorkspaceService(path.resolve(featureStorageDirectory));
    workspaceService.onProgress = progressEvent => process.stderr.write(`${progressEvent.message}\n`);
    return workspaceService;
}

/**
 * @description Prints a machine-readable result.
 * @param {unknown} value Result data.
 * @returns {void} JSON written to stdout.
 */
function print(value)
{
    process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

/**
 * @description Resolves a unique saved identifier or name.
 * @param {FeatureWorkspaceService} workspaceService Shared registry.
 * @param {string} featureNameOrIdentifier Feature identifier or name.
 * @returns {Promise<FeatureWorkspaceSetup>} Exact saved record.
 */
async function findFeature(workspaceService, featureNameOrIdentifier)
{
    await workspaceService.recoverInterrupted();
    const savedFeatures = await workspaceService.listFeatureWorkspaces();
    const matchingFeatures = savedFeatures.filter(savedFeature => savedFeature.identifier === featureNameOrIdentifier || savedFeature.name === featureNameOrIdentifier);
    if(matchingFeatures.length !== 1)
    {
        throw new Error('Use a unique feature identifier from list.');
    }

    return matchingFeatures[0];
}

/**
 * @description Handles the create command using shared feature services.
 * @param {{input: string, apply?: boolean, runTasks?: boolean}} options Command options.
 * @returns {Promise<void>} Prints the result or reports a failure.
 */
async function createFeature(options)
{
    const inputFilePath = options.input;
    const shouldCreateFeature = options.apply;
    const areSetupTasksAuthorized = options.runTasks;
    const featureWorkspaceConfig = JSON.parse(await filesystem.readFile(inputFilePath, 'utf8'));
    if(!featureWorkspaceConfig.folders?.length || !featureWorkspaceConfig.settings)
    {
        throw new Error('Input requires name, folders [{name,path}] and settings.');
    }

    const workspaceService = createFeatureWorkspaceService();
    const perforceConnection = { ...featureWorkspaceConfig.settings.connection, cwd: featureWorkspaceConfig.folders[0].path };
    const perforceService = new PerforceService(perforceConnection);
    const workspaceSetupInput = {
        name: featureWorkspaceConfig.name,
        folders: featureWorkspaceConfig.folders,
        settings: featureWorkspaceConfig.settings,
        perforce: perforceService
    };

    const featureWorkspacePlan = await workspaceService.prepareFeatureWorkspace(workspaceSetupInput);
    featureWorkspacePlan.settings = featureWorkspaceConfig.settings;
    if(!shouldCreateFeature)
    {
        print(featureWorkspacePlan);
        return;
    }

    if(featureWorkspacePlan.setupTasks.length && !areSetupTasksAuthorized)
    {
        throw new Error('Review setupTasks and pass --run-tasks to authorize execution.');
    }

    print(await workspaceService.create(featureWorkspacePlan, perforceService));
}


/**
 * @description Handles the check-delete command using shared feature services.
 * @param {string} featureNameOrIdentifier Feature identifier or name.
 * @returns {Promise<void>} Prints the result or reports a failure.
 */
async function checkDeletion(featureNameOrIdentifier)
{
    const workspaceService = createFeatureWorkspaceService();
    print(await new FeatureRetirement(workspaceService).inspect(await findFeature(workspaceService, featureNameOrIdentifier)));
}


/**
 * @description Handles the retire command using shared feature services.
 * @param {string} featureNameOrIdentifier Feature identifier or name.
 * @param {RetirementOptions & {apply?: boolean}} options Command options.
 * @returns {Promise<void>} Prints the result or reports a failure.
 */
async function retireFeature(featureNameOrIdentifier, options)
{
    const shouldRetireFeature = options.apply;
    const workspaceService = createFeatureWorkspaceService();
    const featureWorkspace = await findFeature(workspaceService, featureNameOrIdentifier);
    const featureRetirement = new FeatureRetirement(workspaceService);
    if(!shouldRetireFeature)
    {
        print(await featureRetirement.inspect(featureWorkspace));
        return;
    }

    print(await featureRetirement.retire(featureWorkspace, options));
}


/**
 * @description Handles the resume command using shared feature services.
 * @param {string} featureNameOrIdentifier Feature identifier or name.
 * @param {{apply?: boolean}} options Command options.
 * @returns {Promise<void>} Prints the result or reports a failure.
 */
async function resumeFeature(featureNameOrIdentifier, options)
{
    const shouldResumeFeature = options.apply;
    const workspaceService = createFeatureWorkspaceService();
    const featureWorkspace = await findFeature(workspaceService, featureNameOrIdentifier);
    if(!shouldResumeFeature)
    {
        print(featureWorkspace);
        return;
    }

    print(await workspaceService.resume(featureWorkspace));
}


/**
 * @description Handles the tasks command using shared feature services.
 * @param {string} featureNameOrIdentifier Feature identifier or name.
 * @param {{apply?: boolean}} options Command options.
 * @returns {Promise<void>} Prints the result or reports a failure.
 */
async function runTasks(featureNameOrIdentifier, options)
{
    const shouldRunSetupTasks = options.apply;
    const workspaceService = createFeatureWorkspaceService();
    const featureWorkspace = await findFeature(workspaceService, featureNameOrIdentifier);
    if(!shouldRunSetupTasks)
    {
        print(featureWorkspace.setupTasks || []);
        return;
    }

    if(!featureWorkspace.steps.includes('write-workspace') || featureWorkspace.state === 'retired')
    {
        throw new Error('The feature must have a created workspace.');
    }

    await withFeatureLock(workspaceService.storage, async () =>
    {
        try
        {
            await FeatureTasks.run(featureWorkspace, workspaceService);
            Object.assign(featureWorkspace, { state: 'ready' });
            delete featureWorkspace.error;
            delete featureWorkspace.failedStage;
        }
        catch(error)
        {
            featureWorkspace.failedStage = featureWorkspace.state;
            featureWorkspace.state = 'failed';
            featureWorkspace.error = error.message;
            throw error;
        }
        finally{ await workspaceService.save(featureWorkspace); }
    });

    print(featureWorkspace);
}


/**
 * @description Handles the open command using shared feature services.
 * @param {string} featureNameOrIdentifier Feature identifier or name.
 * @returns {Promise<void>} Prints the result or reports a failure.
 */
async function openFeature(featureNameOrIdentifier)
{
    const featureWorkspace = await findFeature(createFeatureWorkspaceService(), featureNameOrIdentifier);
    if(featureWorkspace.state !== 'ready' || !featureWorkspace.workspaceFile)
    {
        throw new Error('The feature is not ready to open.');
    }

    const editorArguments = [ '--new-window', featureWorkspace.workspaceFile ];
    if(featureWorkspace.profile)
    {
        editorArguments.push('--profile', featureWorkspace.profile);
    }

    await execa('code', editorArguments, { windowsHide: true });
}

program.name('code-review-feature')
    .description('Create, inspect, prepare and retire CodeReview Perforce features.')
    .option('--storage <directory>', 'Shared feature registry', featureStorage());

program.command('list')
    .description('List saved features')
    .action(async () => print(await createFeatureWorkspaceService().listFeatureWorkspaces()));

program.command('inspect <feature>')
    .description('Read a feature record')
    .action(async featureNameOrIdentifier => print(await findFeature(createFeatureWorkspaceService(), featureNameOrIdentifier)));

program.command('discover <folder>')
    .description('List suggested setup commands without running them')
    .action(async sourceFolderPath => print(await FeatureTasks.discover([{ name: path.basename(sourceFolderPath), path: path.resolve(sourceFolderPath) }])));

program.command('create')
    .requiredOption('--input <file>', 'JSON containing name, folders and settings')
    .option('--apply', 'Create the reviewed feature; otherwise only preview')
    .option('--run-tasks', 'Authorize the setup commands present in the input')
    .action(createFeature);

program.command('check-delete <feature>')
    .description('Preview all deletion blockers and unintegrated changes')
    .action(checkDeletion);

program.command('retire <feature>')
    .option('--apply', 'Remove the checkout and client after fresh checks')
    .option('--delete-branch', 'Submit deletion of feature files; keep depot history')
    .option('--confirm-unintegrated', 'Explicitly approve deletion despite unintegrated submitted changes')
    .action(retireFeature);

program.command('resume <feature>')
    .option('--apply', 'Resume creation after inspecting the failed record')
    .action(resumeFeature);

program.command('tasks <feature>')
    .option('--apply', 'Run unfinished saved commands')
    .action(runTasks);

program.command('open <feature>')
    .description('Open the saved VS Code workspace')
    .action(openFeature);

try
{
    await program.parseAsync();
}
catch(error)
{
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
}
